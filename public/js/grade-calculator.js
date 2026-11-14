const form = document.getElementById('gradeForm');
const prompt = document.getElementById('gradePrompt');
const details = document.getElementById('gradeDetails');
const score = document.getElementById('gradeScore');
const status = document.getElementById('gradeStatus');
const target = document.getElementById('gradeTarget');
const format = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 2 });

form.addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(form);
    const [midterm, final, weight, goal, minimum] = ['midterm', 'final', 'weight', 'target', 'minimum']
        .map(name => Number(data.get(name)));

    const midtermRatio = weight / 100;
    const finalRatio = 1 - midtermRatio;
    const weightedScore = midterm * midtermRatio + final * finalRatio;
    const requiredFinal = Math.max(minimum, (goal - midterm * midtermRatio) / finalRatio);
    const passed = weightedScore + 1e-8 >= goal && final >= minimum;

    score.textContent = format.format(weightedScore);
    status.textContent = passed ? 'Girdiğin koşullara göre geçiyorsun.' : 'Geçme koşulları karşılanmadı.';
    status.classList.toggle('passed', passed);
    target.textContent = requiredFinal > 100 + 1e-8
        ? 'Bu vize notuyla hedefe ulaşmak mümkün değil.'
        : 'Hedef için gereken final notu: ' + format.format(Math.ceil(requiredFinal * 100 - 1e-8) / 100) + '.';
    prompt.hidden = true;
    details.hidden = false;
    if (window.matchMedia('(max-width: 640px)').matches) {
        details.scrollIntoView({ block: 'nearest' });
    }
});
