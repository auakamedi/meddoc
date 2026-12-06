const {pool}=require('../db-v2');
const mail=require('./email');

async function flushPaymentReceipts() {
    if(!mail.hasMailConfig())return {skipped:true};
    const client=await pool.connect();let locked=false;
    const result={sent:0,failed:0};
    try {
        locked=(await client.query('SELECT pg_try_advisory_lock(87124914) AS locked')).rows[0].locked;
        if(!locked)return {skipped:true};
        const {rows}=await client.query(`SELECT r.*,u.email FROM payment_receipts r JOIN users u ON u.id=r.user_id
            WHERE r.sent_at IS NULL AND (r.attempted_at IS NULL OR r.attempted_at<NOW()-INTERVAL '15 minutes')
            ORDER BY r.attempted_at NULLS FIRST,r.created_at LIMIT 10`);
        for(const row of rows) {
            await client.query('UPDATE payment_receipts SET attempted_at=NOW(),attempts=attempts+1 WHERE id=$1',[row.id]);
            try {
                await mail.sendPaymentReceipt({to:row.email,amount:row.amount,reference:row.reference,processedAt:row.created_at});
                await client.query('UPDATE payment_receipts SET sent_at=NOW() WHERE id=$1',[row.id]);
                result.sent++;
            } catch(error){result.failed++;console.error('[PAYMENT RECEIPT]',error.code||error.name);}
        }
        return result;
    } finally {
        if(locked)await client.query('SELECT pg_advisory_unlock(87124914)').catch(()=>{});
        client.release();
    }
}
module.exports={flushPaymentReceipts};
