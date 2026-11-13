document.getElementById('gradeForm').addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const [vize, final, oran, hedef, baraj] = ['midterm','final','weight','target','minimum'].map(key => Number(data.get(key)));
    if (![vize,final,oran,hedef,baraj].every(n => Number.isFinite(n) && n >= 0 && n <= 100) || oran >= 100) return;
    const ağırlık = oran / 100;
    const not = vize*ağırlık + final*(1-ağırlık);
    const finalHedefi = Math.max(baraj, (hedef-vize*ağırlık)/(1-ağırlık));
    const format = n => n.toLocaleString('tr-TR',{maximumFractionDigits:2});
    document.getElementById('gradeResult').textContent =
        'Ağırlıklı not: ' + format(not) + '. Girdiğin kurallara göre ' +
        (not+1e-8 >= hedef && final >= baraj ? 'geçiyorsun.' : 'geçme şartları karşılanmadı.') +
        (finalHedefi > 100 ? ' Bu hedef mevcut vize notuyla ulaşılamaz.' : ' Hedef için gereken en düşük final: '+format(Math.ceil(finalHedefi*100-1e-8)/100)+'.');
});