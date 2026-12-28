/**
 * Cross-module event signaling for conversation lifecycle events.
 *
 * Used to coordinate between whoever changes a conversation and the step
 * streams that follow it. When a user sends a message, the polling loop must
 * transition to ACTIVE state immediately — this EventEmitter bridges that gap.
 */

import { EventEmitter } from "node:events";

export const conversationSignals = new EventEmitter();
conversationSignals.setMaxListeners(100); // One per step stream
