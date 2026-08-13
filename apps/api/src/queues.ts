// Every BullMQ queue this process owns, in one place.
//
// The metrics wiring samples this list rather than a hand-written one: a queue
// added to a module and forgotten here would run with no depth and no failed
// gauge, which is exactly the queue you find out about from a user.
export const INGEST_QUEUE = "ingest";
export const OUTBOX_QUEUE = "outbox-relay";
export const DIGEST_QUEUE = "digest";

export const ALL_QUEUES = [INGEST_QUEUE, OUTBOX_QUEUE, DIGEST_QUEUE] as const;
