const {randomUUID} = require('node:crypto');
const {query,pool} = require('../db-v2');
const iyzico = require('./iyzico');
const {sendPaymentReceipt,hasMailConfig} = require('./email');
const tokenPattern=/^[A-Za-z0-9_-]{1,255}$/;
const configFor = req => { const config=iyzico.getConfig(); return config && (config.mode==='live'||req.user.role==='admin') ? config : null; };
function validateBilling(body={}) {
    return typeof body.identityNumber==='string' && /^\d{11}$/.test(body.identityNumber)
        && typeof body.gsmNumber==='string' && /^\+905\d{9}$/.test(body.gsmNumber)
        && typeof body.address==='string' && body.address.trim().length>=5 && body.address.length<=250
        && typeof body.city==='string' && body.city.trim().length>0 && body.city.length<=60;
}
async function settle(config,order) {
    if (order.completed_at || !order.token) return order;
    const result=await iyzico.request(config,iyzico.RETRIEVE,{locale:'tr',conversationId:order.id,token:order.token});
    if (!iyzico.validResult(result,order,config.secret)) return order;
    return grant(config,order,result);
}
async function grant(config,order,result) {
    // Recheck the signed provider response before any write, even for direct callers.
    if (config.mode!==order.mode || !iyzico.validResult(result,order,config.secret)) throw Error('Unverified payment');
    const client=await pool.connect();let granted=false,row;
    try {
        await client.query('BEGIN');
        await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[order.user_id]);
        row=(await client.query('SELECT * FROM iyzico_checkout_orders WHERE id=$1 FOR UPDATE',[order.id])).rows[0];
        if (!row || row.user_id!==order.user_id || row.token!==order.token || iyzico.amount(row.amount)!==iyzico.amount(order.amount)) throw Error('Order changed');
        if (!row.completed_at) {
            const period=(await client.query(`SELECT NOW() AS starts_at,
                GREATEST(NOW(),COALESCE(MAX(end_date),NOW())) + INTERVAL '1 month' AS ends_at
                FROM subscriptions WHERE user_id=$1 AND status='active' AND LOWER(plan)='premium'`,[row.user_id])).rows[0];
            row=(await client.query(`UPDATE iyzico_checkout_orders SET payment_id=$2,completed_at=NOW(),paid_until=$3,checkout_form_html=NULL
                WHERE id=$1 RETURNING *`,[row.id,result.paymentId,period.ends_at])).rows[0];
            if(config.mode==='live') {
                await client.query(`INSERT INTO payments(user_id,iyzi_payment_id,paid_price,currency,status,provider,provider_order_id,provider_subscription_id,paid_at)
                    VALUES($1,$2,$3,'TRY','SUCCESS','iyzico_oneoff',$2,$4,NOW())`,[row.user_id,result.paymentId,row.amount,row.id]);
                await client.query(`INSERT INTO subscriptions(user_id,plan,status,start_date,end_date,auto_renew,provider,provider_subscription_id)
                    VALUES($1,'premium','active',$2,$3,false,'iyzico_oneoff',$4)`,[row.user_id,period.starts_at,period.ends_at,row.id]);
                // The compat subscription is the entitlement authority for this purchase.
                // Do not create a second manual-looking row in the V2 mirror.
            }
            granted=true;
        }
        await client.query('COMMIT');
    } catch(error) { await client.query('ROLLBACK');throw error; } finally { client.release(); }
    if(granted && config.mode==='live' && hasMailConfig()) {
        void query('SELECT email FROM users WHERE id=$1',[row.user_id]).then(({rows})=>rows[0]?.email && sendPaymentReceipt({to:rows[0].email,amount:row.amount,reference:row.payment_id,processedAt:row.completed_at}))
            .catch(error=>console.error('One-time receipt delivery failed:',error.code||error.name));
    }
    return row;
}
async function availability(req,res) {
    const config=configFor(req);res.set('Cache-Control','no-store');
    if(!config)return res.json({enabled:false});
    try {
        const row=(await query(`SELECT * FROM iyzico_checkout_orders WHERE user_id=$1 AND mode=$2
            AND completed_at IS NULL AND token IS NOT NULL AND checkout_expires_at>NOW() ORDER BY created_at DESC LIMIT 1`,[req.user.id,config.mode])).rows[0];
        if(!row)return res.json({enabled:true});
        const current=await settle(config,row);
        return res.json({enabled:true,checkout:current.completed_at?{orderId:row.id,completed:true,purchase:'one_time'}:
            current.checkout_form_html?{html:current.checkout_form_html,paymentPageUrl:current.payment_page_url,orderId:row.id,purchase:'one_time'}:null});
    } catch {return res.status(503).json({error:'Tek seferlik ödeme durumu kontrol edilemedi.'});}
}
async function initialize(req,res) {
    const config=configFor(req);
    if(!config)return res.status(503).json({error:'Tek seferlik Premium şu anda kullanılamıyor.'});
    if(!validateBilling(req.body))return res.status(400).json({error:'Fatura bilgilerini kontrol edin.'});
    let reserved,client;
    try {
        client=await pool.connect();await client.query('BEGIN');
        const user=(await client.query('SELECT id,email,first_name,last_name FROM users WHERE id=$1 AND is_active FOR UPDATE',[req.user.id])).rows[0];
        if(!user){await client.query('ROLLBACK');return res.sendStatus(401);}
        if(!user.first_name?.trim()||!user.last_name?.trim()){await client.query('ROLLBACK');return res.status(422).json({error:'Profilinize ad ve soyad bilgisi ekleyin.'});}
        const recurring=(await client.query(`SELECT 1 FROM iyzico_memberships WHERE user_id=$1 AND mode=$2 AND reference_code IS NOT NULL AND closed_at IS NULL`,[user.id,config.mode])).rowCount;
        if(recurring){await client.query('ROLLBACK');return res.status(409).json({error:'Otomatik yenilenen aboneliğiniz var. Tek seferlik ödeme için önce Profilim’den otomatik yenilemeyi durdurun.'});}
        const pending=(await client.query(`SELECT * FROM iyzico_checkout_orders WHERE user_id=$1 AND mode=$2 AND completed_at IS NULL
            AND checkout_expires_at>NOW() ORDER BY created_at DESC LIMIT 1`,[user.id,config.mode])).rows[0];
        if(pending){await client.query('COMMIT');return pending.checkout_form_html?res.json({html:pending.checkout_form_html,paymentPageUrl:pending.payment_page_url,orderId:pending.id,purchase:'one_time'}):res.status(409).json({error:'Ödeme formu hazırlanıyor. Birkaç saniye sonra tekrar deneyin.'});}
        const plan=(await client.query("SELECT p.id,s.value FROM subscription_plans p JOIN settings s ON s.key='monthly_price' WHERE LOWER(p.name)='premium' AND p.is_active ORDER BY p.created_at,p.id LIMIT 1")).rows[0];
        const price=iyzico.amount(plan?.value);if(!price||Number(price)<=0)throw Error('Invalid Premium price');
        reserved=randomUUID();
        await client.query(`INSERT INTO iyzico_checkout_orders(id,user_id,plan_id,amount,mode,checkout_expires_at)
            VALUES($1,$2,$3,$4,$5,NOW()+INTERVAL '1 minute')`,[reserved,user.id,plan.id,price,config.mode]);
        await client.query('COMMIT');client.release();client=null;
        const {identityNumber,gsmNumber,address,city}=req.body;
        const contactName=user.first_name+' '+user.last_name;
        const billingAddress={contactName,city:city.trim(),country:'Turkey',address:address.trim()};
        const result=await iyzico.request(config,iyzico.INIT,{locale:'tr',conversationId:reserved,price,paidPrice:price,currency:'TRY',basketId:reserved,
            paymentGroup:'SUBSCRIPTION',enabledInstallments:[1],callbackUrl:config.callbackUrl,
            buyer:{id:user.id,name:user.first_name,surname:user.last_name,email:user.email,identityNumber,gsmNumber,
                registrationAddress:address.trim(),city:city.trim(),country:'Turkey',ip:req.ip},
            billingAddress,shippingAddress:billingAddress,
            basketItems:[{id:plan.id,name:'1 Aylık Premium · Tek Seferlik',category1:'Eğitim',itemType:'VIRTUAL',price}]});
        if(result.status!=='success'||result.conversationId!==reserved||typeof result.token!=='string'||!tokenPattern.test(result.token)||typeof result.checkoutFormContent!=='string'||!result.checkoutFormContent)throw Error('Checkout initialization failed');
        const paymentPageUrl=iyzico.checkoutUrl(result.paymentPageUrl,config.mode);
        if(!paymentPageUrl)throw Error('Invalid secure checkout URL');
        const seconds=Number(result.tokenExpireTime);
        await query(`UPDATE iyzico_checkout_orders SET token=$2,checkout_form_html=$3,checkout_expires_at=NOW()+make_interval(secs=>$4),payment_page_url=$5 WHERE id=$1`,
            [reserved,result.token,result.checkoutFormContent,Number.isFinite(seconds)&&seconds>0?seconds:1800,paymentPageUrl]);
        return res.set('Cache-Control','no-store').json({html:result.checkoutFormContent,paymentPageUrl,orderId:reserved,purchase:'one_time'});
    } catch(error) {
        if(client)await client.query('ROLLBACK').catch(()=>{});
        if(reserved)await query('UPDATE iyzico_checkout_orders SET checkout_expires_at=NOW() WHERE id=$1 AND token IS NULL',[reserved]).catch(()=>{});
        console.error('One-time checkout failed:',error.code||error.name);
        return res.status(502).json({error:'Tek seferlik ödeme başlatılamadı. Lütfen yeniden deneyin.'});
    } finally {if(client)client.release();}
}
async function orderStatus(req,res) {
    const row=(await query('SELECT * FROM iyzico_checkout_orders WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id])).rows[0];
    if(!row)return res.sendStatus(404);
    const config=configFor(req);
    const current=config && config.mode===row.mode?await settle(config,row):row;
    return res.set('Cache-Control','no-store').json({completed:Boolean(current.completed_at && new Date(current.paid_until)>new Date()),sandbox:row.mode==='sandbox'});
}
async function callback(req,res,next) {
    const config=iyzico.getConfig(),token=req.body?.token;
    if(!config||typeof token!=='string'||!tokenPattern.test(token))return next();
    const row=(await query('SELECT * FROM iyzico_checkout_orders WHERE token=$1 AND mode=$2',[token,config.mode])).rows[0];
    if(!row)return next();
    const current=await settle(config,row);
    const destination=new URL(config.callbackUrl).origin;
    return res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}).type('html').send('<!doctype html><meta charset="utf-8"><p>Ödeme sonucu kontrol edildi.</p><script>if(parent!==window)parent.postMessage({iyzicoOrder:'+JSON.stringify(current.id)+'},'+JSON.stringify(destination)+');else location.replace("/?paymentOrder='+current.id+'");</script>');
}
async function webhook(req,res) {
    const config=iyzico.getConfig();
    if(!config)return res.sendStatus(503);
    const {iyziEventType,iyziPaymentId,token,paymentConversationId,status}=req.body||{};
    if(!iyzico.verifyWebhook(config.secret,req.get('X-IYZ-SIGNATURE-V3'),[iyziEventType,iyziPaymentId,token,paymentConversationId,status]))return res.sendStatus(401);
    try {
        const row=(await query('SELECT * FROM iyzico_checkout_orders WHERE token=$1 AND id::text=$2 AND mode=$3',[token,paymentConversationId,config.mode])).rows[0];
        if(!row)return res.sendStatus(404);
        const current=await settle(config,row);
        return res.sendStatus(status==='SUCCESS'&&!current.completed_at?503:204);
    } catch{return res.sendStatus(503);}
}
module.exports={webhook,validateBilling,initialize,availability,settle,grant,orderStatus,callback};
