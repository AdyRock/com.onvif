'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
	EVENT_METRIC_HANDLERS,
	createEventCompareHandlers,
	createEventSpecialHandlers,
	eventMatchesActiveSource,
	getEventSourceTokens,
	triggerMotionSnapshotReady
} = require('../drivers/camera/event-routing');

async function runTests()
{
	const activeSource = {
		sourceToken: 'VideoSourceToken003',
		videoSourceConfigurationToken: 'VideoSourceConfigurationToken003'
	};
	const analyticsSource = [
		{ $: { Name: 'VideoSourceConfigurationToken', Value: 'VideoSourceConfigurationToken003' } },
		{ $: { Name: 'VideoAnalyticsConfigurationToken', Value: 'VideoAnalyticsConfigurationToken003' } },
		{ $: { Name: 'Rule', Value: 'MyMotionDetectorRule' } }
	];
	assert.deepStrictEqual(getEventSourceTokens(analyticsSource), ['VideoSourceConfigurationToken003']);
	assert.strictEqual(eventMatchesActiveSource(analyticsSource, 'VideoSourceToken003', activeSource), true);
	assert.strictEqual(eventMatchesActiveSource(
		{ $: { Name: 'Source', Value: 'VideoSourceToken003' } },
		'VideoSourceToken003',
		activeSource
	), true);
	assert.strictEqual(eventMatchesActiveSource(
		{ $: { Name: 'Source', Value: 'VideoSourceToken004' } },
		'VideoSourceToken003',
		activeSource
	), false);
	assert.strictEqual(eventMatchesActiveSource(
		{ $: { Name: 'Rule', Value: 'MyMotionDetectorRule' } },
		'VideoSourceToken003',
		activeSource
	), true);

	// Metric handler table checks
	assert.ok(EVENT_METRIC_HANDLERS['Monitoring/ProcessorUsage:Value']);
	assert.ok(EVENT_METRIC_HANDLERS['Device/HardwareFailure/StorageFailure:Failed']);
	assert.ok(EVENT_METRIC_HANDLERS['AudioAnalytics/Audio/DetectedSound:IsSoundDetected']);
	assert.strictEqual(EVENT_METRIC_HANDLERS['Monitoring/ProcessorUsage:Value'].transform(0.5), 50);
	assert.strictEqual(EVENT_METRIC_HANDLERS['Monitoring/ProcessorUsage:Value'].transform(37), 37);

	// Compare handler binding checks
	const compareCalls = [];
	const compareDevice = {
		triggerVisitorEvent: async (value) => compareCalls.push(['visitor', value]),
		triggerPersonEvent: async (value) => compareCalls.push(['person', value]),
		triggerFaceEvent: async (value) => compareCalls.push(['face', value]),
		triggerVehicleEvent: async (value) => compareCalls.push(['vehicle', value]),
		triggerDogCatEvent: async (value) => compareCalls.push(['dogcat', value])
	};
	const compareHandlers = createEventCompareHandlers(compareDevice);

	await compareHandlers['RuleEngine/MyRuleDetector/Visitor:State'](true);
	await compareHandlers['RuleEngine/PeopleDetector/People:IsPeople'](false);
	await compareHandlers['RuleEngine/MyRuleDetector/FaceDetect:State'](true);
	await compareHandlers['RuleEngine/MyRuleDetector/VehicleDetect:State'](true);
	await compareHandlers['RuleEngine/MyRuleDetector/DogCatDetect:State'](false);

	assert.deepStrictEqual(compareCalls, [
		['visitor', true],
		['person', false],
		['face', true],
		['vehicle', true],
		['dogcat', false]
	]);

	// Special handler binding checks
	const specialCalls = [];
	const specialDevice = {
		routeLineCrossedEvent: (value) =>
		{
			specialCalls.push(['line', value]);
			return true;
		},
		routeLineCrossedStateEvent: (value) =>
		{
			if (value === true)
			{
				specialCalls.push(['line-state', value]);
			}
			return true;
		},
		routeDarkImageEvent: (value) =>
		{
			specialCalls.push(['dark', value]);
			return true;
		}
	};
	const specialHandlers = createEventSpecialHandlers(specialDevice);
	assert.strictEqual(specialHandlers['RuleEngine/LineDetector/Crossed:ObjectId']('abc'), true);
	assert.strictEqual(specialHandlers['RuleEngine/LineDetector/Crossed:State'](true), true);
	assert.strictEqual(specialHandlers['RuleEngine/LineDetector/Crossed:State'](false), true);
	assert.strictEqual(specialHandlers['VideoSource/ImageTooDark/ImagingService:State'](false), true);
	assert.deepStrictEqual(specialCalls, [
		['line', 'abc'],
		['line-state', true],
		['dark', false]
	]);

	// Motion snapshot trigger test
	const updateCalls = [];
	const triggerCalls = [];
	const eventImage = {
		update: async () =>
		{
			updateCalls.push('update');
		}
	};
	const device = { id: 'camera-1' };
	const driver = {
		eventShotReadyTrigger: {
			trigger: async (triggerDevice, tokens) =>
			{
				triggerCalls.push([triggerDevice, tokens]);
			}
		}
	};
	await triggerMotionSnapshotReady(driver, device, eventImage);
	assert.deepStrictEqual(updateCalls, ['update']);
	assert.strictEqual(triggerCalls.length, 1);
	assert.strictEqual(triggerCalls[0][0], device);
	assert.strictEqual(triggerCalls[0][1].eventImage, eventImage);

	await assert.rejects(
		triggerMotionSnapshotReady(driver, device, null),
		/registered/
	);

	const appManifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app.json'), 'utf8'));
	const motionSnapshotCard = appManifest.flow.triggers.find((trigger) => trigger.id === 'eventShotReadyTrigger');
	assert.ok(motionSnapshotCard, 'Motion snapshot ready card must exist');
	assert.deepStrictEqual(
		motionSnapshotCard.tokens.map((token) => ({ name: token.name, type: token.type })),
		[{ name: 'eventImage', type: 'image' }]
	);

	console.log('event-routing tests passed');
}

runTests().catch((err) =>
{
	console.error(err);
	process.exit(1);
});
