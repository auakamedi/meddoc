const jwt = require('jsonwebtoken');
(async()=>{
  const token = jwt.sign({
    id: 'bb18ad17-c97e-4738-9f2f-b3c5d0e1d05d',
    email: 'acary9198@gmail.com',
    role: 'user'
  }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const res = await fetch('http://localhost:3000/api/data/exams', {
    headers: { Authorization: `Bearer ${token}` }
  });
  const text = await res.text();
  console.log('STATUS=' + res.status);
  console.log(text.slice(0, 2000));
})().catch(err => { console.error(err); process.exit(1); });
