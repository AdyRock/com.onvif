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

	console.log('camera-time-auth tests passed');
}

runTests();
