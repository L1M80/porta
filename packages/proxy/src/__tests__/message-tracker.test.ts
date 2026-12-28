import { beforeEach, describe, expect, it } from "vitest";
import { ConversationMessageTracker } from "../message-tracker.js";

describe("ConversationMessageTracker", () => {
  it("annotates pending user steps in order", () => {
    const tracker = new ConversationMessageTracker();
    tracker.trackPendingMessage("conv-1", "opt-1", 4, 1_000);
    tracker.trackPendingMessage("conv-1", "opt-2", 4, 1_000);

    const annotated = tracker.annotateSteps(
      "conv-1",
      3,
      [
        { type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE" },
        { type: "CORTEX_STEP_TYPE_USER_INPUT", userInput: { items: [] } },
        { type: "CORTEX_STEP_TYPE_RUN_COMMAND" },
        { type: "CORTEX_STEP_TYPE_USER_INPUT", userInput: { items: [] } },
      ],
      1_500,
    ) as Array<Record<string, unknown>>;

    expect(annotated[1].clientMessageId).toBe("opt-1");
    expect(annotated[3].clientMessageId).toBe("opt-2");
  });

  it("replays recent confirmed annotations on later fetches", () => {
    const tracker = new ConversationMessageTracker();
    tracker.trackPendingMessage("conv-1", "opt-1", 10, 1_000);

    tracker.annotateSteps(
      "conv-1",
      10,
      [{ type: "CORTEX_STEP_TYPE_USER_INPUT", userInput: { items: [] } }],
      1_500,
    );

    const annotated = tracker.annotateSteps(
      "conv-1",
      10,
      [{ type: "CORTEX_STEP_TYPE_USER_INPUT", userInput: { items: [] } }],
      2_000,
    ) as Array<Record<string, unknown>>;

    expect(annotated[0].clientMessageId).toBe("opt-1");
  });

  describe("of several messages", () => {
    const SECOND = 1_000;
    let tracker: ConversationMessageTracker;
    let now: number;
    /** Sends a message while there are so many steps, and says so afterwards. */
    const send = (id: string, stepCount: number) => {
      tracker.expectMessage("conv-1", stepCount, now);
      return () => tracker.trackPendingMessage("conv-1", id, stepCount, now);
    };
    /** The IDs of so many steps from an offset on, all of them messages. */
    const idsAt = (offset: number, count = 1) =>
      tracker
        .annotateSteps(
          "conv-1",
          offset,
          Array.from({ length: count }, () => ({
            type: "CORTEX_STEP_TYPE_USER_INPUT",
          })),
          now,
        )
        .map((step) => (step as { clientMessageId?: string }).clientMessageId);

    beforeEach(() => {
      tracker = new ConversationMessageTracker();
      now = 0;
    });

    it("gives the one in the place of an undone one its own ID", () => {
      send("opt-1", 3)();
      expect(idsAt(3)).toEqual(["opt-1"]);
      send("opt-2", 4)();
      expect(idsAt(3, 2)).toEqual(["opt-1", "opt-2"]);

      send("opt-3", 4)();
      expect(idsAt(3, 2)).toEqual(["opt-1", "opt-3"]);
    });

    it("gives the one before an undone one that nobody has seen its own ID", () => {
      send("opt-1", 8)();
      send("opt-2", 3)();
      expect(idsAt(3)).toEqual(["opt-2"]);
    });

    it("keeps the ID of one that arrives while the next one goes out", () => {
      send("opt-1", 3)();
      const confirmSending = send("opt-2", 3);
      expect(idsAt(3)).toEqual(["opt-1"]);
      confirmSending();
      expect(idsAt(3, 2)).toEqual(["opt-1", "opt-2"]);
    });

    it("does not give the ID of one that nobody has seen to a later one", () => {
      send("opt-1", 3)();
      now += 60 * SECOND;
      send("opt-2", 140)();
      now += 60 * SECOND;
      send("opt-3", 280)();
      expect(idsAt(280)).toEqual(["opt-3"]);
      expect(idsAt(140)).toEqual(["opt-2"]);

      // Its device comes back and looks at what it has missed.
      expect(idsAt(3)).toEqual(["opt-1"]);
    });
  });

  it("remembers a message for a day, for a device that was away", () => {
    const tracker = new ConversationMessageTracker();
    const HOUR = 60 * 60 * 1000;
    const idAfter = (hours: number) => {
      const [step] = tracker.annotateSteps(
        "conv-1",
        5,
        [{ type: "CORTEX_STEP_TYPE_USER_INPUT", userInput: { items: [] } }],
        hours * HOUR,
      ) as Array<Record<string, unknown>>;
      return step.clientMessageId;
    };
    tracker.trackPendingMessage("conv-1", "opt-1", 5, 0);

    // Nobody looks at the conversation until then.
    expect(idAfter(23)).toBe("opt-1");
    expect(idAfter(46)).toBe("opt-1");
    expect(idAfter(48)).toBeUndefined();

    tracker.trackPendingMessage("conv-1", "opt-2", 5, 48 * HOUR);
    expect(idAfter(72)).toBeUndefined();
  });

  it("knows a message until its day is over, or it is undone", () => {
    const tracker = new ConversationMessageTracker();
    const DAY = 24 * 60 * 60 * 1000;
    const knows = (id: string, now: number) =>
      tracker.hasMessage("conv-1", id, now);
    expect(knows("opt-1", 0)).toBe(false);

    tracker.trackPendingMessage("conv-1", "opt-1", 5, 0);
    expect(knows("opt-1", 0)).toBe(true);
    expect(knows("opt-2", 0)).toBe(false);
    expect(tracker.hasMessage("conv-2", "opt-1", 0)).toBe(false);
    expect(knows("opt-1", DAY)).toBe(false);

    tracker.trackPendingMessage("conv-1", "opt-2", 5, DAY);
    const step = { type: "CORTEX_STEP_TYPE_USER_INPUT" };
    tracker.annotateSteps("conv-1", 5, [step], DAY + 1);
    expect(knows("opt-2", DAY + 1)).toBe(true);
    tracker.expectMessage("conv-1", 5, DAY + 2);
    expect(knows("opt-2", DAY + 2)).toBe(false);
  });

  it("does not annotate corrupted placeholder user steps", () => {
    const tracker = new ConversationMessageTracker();
    tracker.trackPendingMessage("conv-1", "opt-1", 7, 1_000);

    const annotated = tracker.annotateSteps(
      "conv-1",
      7,
      [
        {
          type: "CORTEX_STEP_TYPE_USER_INPUT",
          _corrupted: true,
          userInput: { items: [{ text: "broken" }] },
        },
        { type: "CORTEX_STEP_TYPE_USER_INPUT", userInput: { items: [] } },
      ],
      1_500,
    ) as Array<Record<string, unknown>>;

    expect(annotated[0].clientMessageId).toBeUndefined();
    expect(annotated[1].clientMessageId).toBe("opt-1");
  });

  it("clears all state for a conversation", () => {
    const tracker = new ConversationMessageTracker();
    tracker.trackPendingMessage("conv-1", "opt-1", 2, 1_000);
    tracker.clearConversation("conv-1");

    const annotated = tracker.annotateSteps(
      "conv-1",
      2,
      [{ type: "CORTEX_STEP_TYPE_USER_INPUT", userInput: { items: [] } }],
      1_500,
    ) as Array<Record<string, unknown>>;

    expect(annotated[0].clientMessageId).toBeUndefined();
  });
});
