// Loaded by every Jest run (unit/integration and e2e) after dotenv.
// Tests share Redis with the Compose `video-worker`; a dedicated BullMQ prefix
// keeps test jobs out of the dev worker's queues.
process.env.QUEUE_PREFIX = 'streamtube-test';
