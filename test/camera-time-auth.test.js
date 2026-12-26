'use strict';

const assert = require('assert');
const { Cam } = require('../lib/onvif');
const { parseSOAPString } = require('../lib/onvif/lib/utils');

const success = '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">' +
	'<s:Body><GetSystemDateAndTimeResponse><SystemDateAndTime><UTCDateTime>' +
	'<Time><Hour>12</Hour><Minute>34</Minute><Second>56</Second></Time>' +
	'<Date><Year>2026</Year><Month>11</Month><Day>28</Day></Date>' +
	'</UTCDateTime></SystemDateAndTime></GetSystemDateAndTimeResponse></s:Body></s:Envelope>';

function fault(code)
{
	return '<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope">' +
		'<env:Body><env:Fault><env:Code><env:Value>env:Sender</env:Value>' +
		'<env:Subcode><env:Value>' + code + '</env:Value></env:Subcode></env:Code>' +
		'<env:Reason><env:Text>Security header error</env:Text></env:Reason>' +
		'</env:Fault></env:Body></env:Envelope>';
}

function runRequest(firstResponse, statusCode)
{
	const cam = Object.create(Cam.prototype);
	cam.hostname = 'camera';
	cam.username = 'user';
	cam.password = 'password';
	cam.homey = { app: { updateLog() {}, varToString: String } };
	const requests = [];
	let result;
	cam._requestPart2 = (options, callback) =>
	{
		requests.push(options.body);
		parseSOAPString(requests.length === 1 ? firstResponse : success, callback, requests.length === 1 ? statusCode : 200);
	};
	cam.getSystemDateAndTime((err, date, xml) =>
	{
		result = { err, date, xml };
	});
	assert.ok(result, 'callback must be called');
	return { requests, result };
}

function runTests()
{
	for (const [response, status] of [
		[fault('ter:NotAuthorized'), 500],
		[fault('ter:nOtAuThOrIzEd'), 500],
		[fault('sender not authorized'), 500],
		['Unauthorized', 500],
		['Authentication required', 401]
	]) {
		const { requests, result } = runRequest(response, status);
		assert.strictEqual(requests.length, 2);
		assert.ok(!requests[0].includes('<UsernameToken>'));
		assert.ok(requests[1].includes('<UsernameToken>'));
		assert.ok(requests[1].includes('#PasswordDigest'));
		assert.ifError(result.err);
		assert.strictEqual(result.date.toISOString(), '2026-11-28T12:34:56.000Z');
	}

	const successful = runRequest(success, 200);
	assert.strictEqual(successful.requests.length, 1);
	assert.ifError(successful.result.err);

	const unrelated = runRequest(fault('ter:OtherFault'), 500);
	assert.strictEqual(unrelated.requests.length, 1);
	assert.ok(unrelated.result.err);

	const malformed = runRequest('<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body><GetSystemDateAndTimeResponse><Unexpected /></GetSystemDateAndTimeResponse></s:Body></s:Envelope>', 200);
	assert.strictEqual(malformed.requests.length, 1);
	assert.ok(malformed.result.err);
	assert.ok(malformed.result.err.message.includes('Malformed GetSystemDateAndTimeResponse'));

	const incomplete = runRequest('<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body><GetSystemDateAndTimeResponse><SystemDateAndTime><UTCDateTime><Time /></UTCDateTime></SystemDateAndTime></GetSystemDateAndTimeResponse></s:Body></s:Envelope>', 200);
	assert.strictEqual(incomplete.requests.length, 1);
	assert.ok(incomplete.result.err);
	assert.ok(incomplete.result.err.message.includes('Malformed GetSystemDateAndTimeResponse'));

}

runTests();

function createPullTestCamera()
{
	const cam = Object.create(Cam.prototype);
	const timers = [];
	cam.hostname = 'camera';
	cam.username = 'user';
	cam.password = 'password';
	cam.events = {};
	cam.pullPointFailureCount = 0;
	cam.pullPointDisabled = false;
	cam.eventEmitter = new (require('events').EventEmitter)();
	cam.homey = {
		app: { updateLog() {}, varToString: String },
		setTimeout(callback, delay, ...args) { timers.push(() => callback(...args)); }
	};
	cam.on('event', () => {});
	cam.unsubscribe = () => {};
	return { cam, timers };
}

const subscriptionResponse = '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">' +
	'<s:Body><CreatePullPointSubscriptionResponse><SubscriptionReference><Address>http://camera/events</Address>' +
	'</SubscriptionReference></CreatePullPointSubscriptionResponse></s:Body></s:Envelope>';

function testPullPointRetries()
{
	{
		const { cam, timers } = createPullTestCamera();
		let attempts = 0;
		let unavailable = 0;
		cam.on('pullPointUnavailable', () => { unavailable++; });
		cam._request = (options, callback) =>
		{
			attempts++;
			parseSOAPString(fault('ter:NotAuthorized'), callback, 500);
		};
		cam._eventRequest();
		assert.strictEqual(attempts, 1);
		assert.strictEqual(cam.pullPointDisabled, false, 'a generic Sender fault must not disable pull immediately');
		assert.strictEqual(timers.length, 1, 'a failed initial subscription must be retried');
		timers.shift()();
		assert.strictEqual(attempts, 2);
		assert.strictEqual(cam.pullPointDisabled, false);
		assert.strictEqual(timers.length, 1);
		timers.shift()();
		assert.strictEqual(attempts, 3);
		assert.strictEqual(cam.pullPointDisabled, true);
		assert.strictEqual(unavailable, 1);
		assert.strictEqual(timers.length, 0);
	}

	{
		const { cam, timers } = createPullTestCamera();
		let subscriptions = 0;
		let pulls = 0;
		let unavailable = 0;
		cam.on('pullPointUnavailable', () => { unavailable++; });
		cam._request = (options, callback) =>
		{
			if (options.body.includes('<CreatePullPointSubscription '))
			{
				subscriptions++;
				parseSOAPString(subscriptionResponse, callback, 200);
			}
			else
			{
				pulls++;
				callback(new Error('socket hang up'), null, '', 0);
			}
		};
		cam._eventRequest();
		while (timers.length) timers.shift()();
		assert.strictEqual(subscriptions, 3);
		assert.strictEqual(pulls, 3);
		assert.strictEqual(cam.pullPointDisabled, true);
		assert.strictEqual(unavailable, 1);
	}

	{
		const { cam } = createPullTestCamera();
		cam.pullPointFailureCount = 2;
		let calls = 0;
		cam._request = (options, callback) => parseSOAPString(fault('ter:InvalidArgVal'), callback, 500);
		cam.createPullPointSubscription((err) =>
		{
			calls++;
			assert.ok(err);
		});
		assert.strictEqual(calls, 1, 'subscription callback must run even when pull is disabled');
	}

	{
		const { cam, timers } = createPullTestCamera();
		let pulls = 0;
		cam._request = (options, callback) =>
		{
			if (options.body.includes('<CreatePullPointSubscription '))
			{
				parseSOAPString(subscriptionResponse, callback, 200);
			}
			else if (++pulls === 1)
			{
				callback(new Error('socket hang up'), null, '', 0);
			}
			else
			{
				parseSOAPString('<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body><PullMessagesResponse><Result>ok</Result></PullMessagesResponse></s:Body></s:Envelope>', callback, 200);
			}
		};
		cam.renew = (options, callback) =>
		{
			cam.removeAllListeners('event');
			callback.call(cam, null, {});
		};
		cam._eventRequest();
		assert.strictEqual(cam.pullPointFailureCount, 1);
		timers.shift()();
		assert.strictEqual(pulls, 2);
		assert.strictEqual(cam.pullPointFailureCount, 0, 'successful polling resets consecutive failures');
		assert.strictEqual(cam.pullPointDisabled, false);
	}

	{
		const { cam, timers } = createPullTestCamera();
		let attempts = 0;
		cam._request = (options, callback) =>
		{
			attempts++;
			parseSOAPString(fault('ter:InvalidArgVal'), callback, 500);
		};
		cam._eventRequest();
		assert.strictEqual(cam.pullPointDisabled, false, 'one InvalidArgVal must not disable pull');
		cam.removeAllListeners('event');
		timers.shift()();
		assert.strictEqual(attempts, 1, 'stopping event listening must stop retries');
	}
}

testPullPointRetries();
console.log('camera-time-auth and pull-point tests passed');
