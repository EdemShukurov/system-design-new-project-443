import http from 'k6/http';
import { check } from 'k6';

const profile = JSON.parse(open('./profile.json'));
const targetUrl = __ENV.TARGET_URL ?? 'http://nginx:8080';
const peak = profile.peak;
const scenario = (
  name: string,
  rates: [number, number, number],
  preAllocatedVUs: number,
  maxVUs: number,
) => ({
  executor: 'ramping-arrival-rate',
  exec: name,
  startRate: rates[0],
  timeUnit: '1s',
  stages: [
    { duration: peak.warmup, target: rates[0] },
    { duration: peak.baselineDuration, target: rates[0] },
    { duration: peak.workloadDuration, target: rates[1] },
    { duration: peak.rampToPeakDuration, target: rates[2] },
    { duration: peak.peakDuration, target: rates[2] },
  ],
  preAllocatedVUs,
  maxVUs,
  gracefulStop: '10s',
});

export const options = {
  scenarios: {
    orders: scenario('orders', peak.orderRates, 20, 100),
    trip_reads: scenario('trip_reads', peak.readRates, 100, 1500),
    driver_locations: scenario('driver_locations', peak.locationRates, 150, 3000),
  },
  thresholds: {
    checks: ['rate==1'],
    http_req_failed: [`rate<=${profile.targets.errorRate}`],
    'http_req_duration{scenario:trip_reads}': [`p(95)<${profile.targets.tripReadP95Ms}`],
    dropped_iterations: ['count==0'],
  },
};

export const orders = () => {
  const key = `peak-${__VU}-${__ITER}-${Date.now()}`;
  const response = http.post(
    `${targetUrl}/trips`,
    JSON.stringify({
      passengerId: 1 + ((__VU - 1) % 1000),
      pickupAddress: 'улица Лесная, 10',
      destinationAddress: 'улица Садовая, 5',
    }),
    {
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      timeout: '5s',
      redirects: 0,
    },
  );
  check(response, { 'order created': (result) => result.status === 201 });
};

export const trip_reads = () => {
  const response = http.get(`${targetUrl}/trips/1`, { timeout: '2s', redirects: 0 });
  check(response, { 'trip state returned': (result) => result.status === 200 });
};

export const driver_locations = () => {
  const driverId = 1 + ((__VU - 1) % 1000);
  const response = http.post(
    `${targetUrl}/drivers/${driverId}/location`,
    JSON.stringify({ lat: 55.751244, lon: 37.618423 }),
    {
      headers: { 'content-type': 'application/json' },
      timeout: '2s',
      redirects: 0,
    },
  );
  check(response, { 'driver location updated': (result) => result.status === 200 });
};
