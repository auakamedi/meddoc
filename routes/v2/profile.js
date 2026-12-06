const express=require('express');
const {query}=require('../../db-v2');
const {authMiddleware}=require('../../middleware/v2/auth');
const router=express.Router();
function normalizeName(value) {
    if(typeof value!=='string')return null;
    const name=value.normalize('NFC').trim().replace(/\s+/gu,' ');
    return name.length>=1 && name.length<=100 && /^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u.test(name) ? name : null;
}
router.put('/',authMiddleware,async(req,res)=>{
    const first=normalizeName(req.body?.first_name),last=normalizeName(req.body?.last_name);
    if(!first||!last)return res.status(400).json({error:'Adınızı ve soyadınızı ayrı alanlara girin. Her alan en fazla 100 karakter olabilir.'});
    try {
        const {rows}=await query(`UPDATE users SET first_name=$2,last_name=$3
            WHERE id=$1 AND is_active=true RETURNING id,first_name,last_name`,[req.user.id,first,last]);
        if(!rows[0])return res.status(403).json({error:'Hesabınız şu anda güncellenemiyor.'});
        const user=rows[0];user.name=[user.first_name,user.last_name].join(' ');
        res.set('Cache-Control','no-store').json({user});
    } catch(error) {
        console.error('Profile name update failed:',error.code||error.name);
        res.status(503).json({error:'Profil bilgileri kaydedilemedi. Lütfen tekrar deneyin.'});
    }
});
module.exports=router;
module.exports.normalizeName=normalizeName;
