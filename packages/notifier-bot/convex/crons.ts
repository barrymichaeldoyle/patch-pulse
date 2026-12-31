import { cronJobs } from 'convex/server';
import { internal } from './_generated/api';

const crons = cronJobs();

crons.interval(
  'poll npm packages',
  { hours: 6 },
  internal.polling.checkForUpdates,
  {},
);

crons.interval(
  'verify Discord membership',
  { hours: 24 },
  internal.subscribers.checkDiscordMembership,
  { cursor: null },
);
crons.interval(
  'deliver pending notifications',
  { minutes: 1 },
  internal.polling.deliverPending,
  {},
);
crons.interval(
  'report persistent notification failures',
  { hours: 1 },
  internal.polling.reportFailures,
  {},
);
export default crons;
