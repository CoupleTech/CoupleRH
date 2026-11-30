async function test() {
  const res = await fetch('http://127.0.0.1:4000/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'admin@couplerh.com.br',
      password: 'Admin@CoupleRH2026!'
    })
  });
  const data = await res.json();
  console.log('[LOGIN TEST RESPONSE STATUS]', res.status);
  console.log('[LOGIN TEST RESULT]', JSON.stringify(data, null, 2));
}

test();
