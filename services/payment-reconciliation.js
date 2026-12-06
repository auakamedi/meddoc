const {query,pool}=require('../db-v2');
const iyzico=require('./iyzico');

async function reconcilePayments() {
    const config=iyzico.getConfig();
    if(!config)return {skipped:true};
    const client=await pool.connect();
    let locked=false;
    const counts={checked:0,failed:0};
    try {
        locked=(await client.query('SELECT pg_try_advisory_lock(87124913) AS locked')).rows[0].locked;
        if(!locked)return {skipped:true};
        const recurring=require('../routes/v2/payment');
        for(const [table,condition,settle] of [
            // A hosted checkout token is not a payment record. iyzico returns 5122
            // for detail lookups until the customer submits the form. Browser returns
            // and signed webhooks settle these; only real subscriptions are polled here.
            ['iyzico_memberships',"access_revoked_at IS NULL AND reference_code IS NOT NULL AND (closed_at IS NULL OR paid_until>NOW()-INTERVAL '7 days')",recurring.settle]
        ]) {
            const {rows}=await query(`SELECT * FROM ${table} WHERE mode=$1 AND (${condition})
                AND (reconciled_at IS NULL OR reconciled_at<NOW()-INTERVAL '5 minutes')
                ORDER BY reconciled_at NULLS FIRST,id LIMIT 20`,[config.mode]);
            for(const row of rows) {
                try {await settle(config,row);counts.checked++;}
                catch(error){counts.failed++;console.error('[PAYMENT SYNC]',table,error.code||error.name);}
                finally {await query(`UPDATE ${table} SET reconciled_at=NOW() WHERE id=$1`,[row.id]);}
            }
        }
        return counts;
    } finally {
        if(locked)await client.query('SELECT pg_advisory_unlock(87124913)').catch(()=>{});
        client.release();
    }
}
module.exports={reconcilePayments};
