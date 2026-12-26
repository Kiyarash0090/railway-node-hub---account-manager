/** Shared monitor sync-backoff state. Kept in its own module so the
 *  monitor (records failures), bot sync paths and the web sync endpoint
 *  (reset on manual/successful sync) can all reach it without import
 *  cycles. In-memory only: a process restart retries promptly, which is
 *  the safe direction. */

import { FailureBackoff } from '../../utils/backoff';

export const monitorSyncBackoff = new FailureBackoff();
