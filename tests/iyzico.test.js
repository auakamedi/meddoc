const test = require('node:test');
const assert = require('node:assert/strict');
const {createHmac} = require('node:crypto');
const iyzico = require('../services/iyzico');

const secret = 'test-only-key';
const order = {id:'99ff7c73-ef68-417d-a254-6c152a122cdc', amount:'49.90', token:'test-checkout-token'};
const mac = text => createHmac('sha256', secret).update(text).digest('hex');
const response = {status:'success', paymentStatus:'SUCCESS', fraudStatus:1, paymentId:'12345',
    currency:'TRY', basketId:order.id, conversationId:order.id, price:49.9, paidPrice:'49.90', token:order.token};
response.signature = mac(['SUCCESS','12345','TRY',order.id,order.id,'49.9','49.9',order.token].join(':'));

test('checkout result must bind signed amount, currency, order, token and approved fraud status', () => {
    assert.equal(iyzico.validResult(response, order, secret), true);
    for (const patch of [{paidPrice:'49.89'}, {price:49}, {currency:'USD'}, {basketId:'other'}, {conversationId:'other'},
        {token:'other'}, {fraudStatus:0}, {fraudStatus:-1}, {paymentStatus:'FAILURE'}, {signature:'a'.repeat(64)}]) {
        assert.equal(iyzico.validResult({...response,...patch}, order, secret), false);
    }
    assert.equal(iyzico.validResult(response, {...order,amount:'10.00'}, secret), false);
});

test('request and webhook signatures use their respective payload formats', () => {
    const body = '{"locale":"tr"}';
    const path = iyzico.INIT;
    const nonce = '123456789';
    const auth = iyzico.authorization({apiKey:'fake',secret},path,body,nonce);
    assert.equal(auth, 'IYZWSv2 ' + Buffer.from('apiKey:fake&randomKey:'+nonce+'&signature:'+mac(nonce+path+body)).toString('base64'));
    const fields = ['CHECKOUT_FORM_AUTH','12345',order.token,order.id,'SUCCESS'];
    const signature = mac(secret + fields.join(''));
    assert.equal(iyzico.verifyWebhook(secret, signature, fields), true);
    assert.equal(iyzico.verifyWebhook(secret, signature, [...fields.slice(0,-1),'FAILURE']), false);
});

test('checkout redirects are restricted to the matching iyzico HTTPS origin', () => {
    assert.ok(iyzico.checkoutUrl('https://sandbox-cpp.iyzipay.com/?token=example','sandbox'));
    assert.equal(iyzico.checkoutUrl('https://sandbox-cpp.iyzipay.com/?token=example','live'),null);
    assert.equal(iyzico.checkoutUrl('https://cpp.iyzipay.com.evil.invalid/','live'),null);
    assert.equal(iyzico.checkoutUrl('http://cpp.iyzipay.com/','live'),null);
});

test('subscription webhook V3 uses merchant then secret, unlike checkout webhook V3',()=>{
    const fields=['12345','subscription.order.success','subscription-id','order-id','customer-id'];
    const expected=mac(fields[0]+secret+fields.slice(1).join(''));
    assert.equal(iyzico.verifySubscriptionWebhook(secret,expected,fields),true);
    assert.equal(iyzico.verifySubscriptionWebhook(secret,mac(secret+fields.join('')),fields),false);
    assert.equal(iyzico.verifySubscriptionWebhook(secret,expected,[...fields.slice(0,4),'different-customer']),false);
    assert.equal(iyzico.verifySubscriptionWebhook(secret,expected,[...fields.slice(0,4),null]),false);
});

test('recurring plan and paid periods reject wrong intervals, prices and failed orders', () => {
    const {validPlan,successfulPeriods}=require('../routes/v2/payment');
    const plan={referenceCode:order.id,currencyCode:'TRY',price:49.9,paymentInterval:'MONTHLY',paymentIntervalCount:1,
        planPaymentType:'RECURRING',status:'ACTIVE',trialPeriodDays:0,recurrenceCount:null};
    assert.equal(validPlan(plan,order.id,'49.90'),true);
    for(const patch of [{paymentInterval:'WEEKLY'},{price:50},{recurrenceCount:12},{trialPeriodDays:7}])
        assert.equal(validPlan({...plan,...patch},order.id,'49.90'),false);
    const paid={referenceCode:order.id,orderStatus:'SUCCESS',currencyCode:'TRY',price:49.9,startPeriod:1700000000000,endPeriod:1702600000000};
    const orders=[paid,{...paid,orderStatus:'FAILED',endPeriod:1705300000000},{...paid,price:1},{...paid,currencyCode:'USD'}];
    assert.deepEqual(successfulPeriods({orders},order),[paid]);
});
