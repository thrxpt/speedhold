import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  attachNumberFlowHost,
  createSpeedNumberFlow,
  DEFAULT_SPEED_NUMBER_FORMATTER,
  formatSpeedNumberData,
  INDICATOR_SPEED_TIMING,
  POPUP_SPEED_TIMING,
  SPEED_OPACITY_TIMING,
} from "../utils/speed-number";

describe("formatSpeedNumberData", () => {
  test("formats valid, negative-zero, and non-finite speeds with hoisted formatter", () => {
    assert.equal(DEFAULT_SPEED_NUMBER_FORMATTER.format(2), "2.0");

    const two = formatSpeedNumberData(2);
    assert.equal(two.value, 2);
    assert.equal(two.valueAsString, "2.0×");
    assert.equal(two.post[0]?.value, "×");

    const twoPointFive = formatSpeedNumberData(2.5);
    assert.equal(twoPointFive.valueAsString, "2.5×");

    const negZero = formatSpeedNumberData(-0);
    assert.equal(negZero.valueAsString, "0.0×");

    const invalid = formatSpeedNumberData(Number.NaN);
    assert.equal(invalid.valueAsString, "0.0×");
  });
});

describe("attachNumberFlowHost / createSpeedNumberFlow", () => {
  test("stubs ElementInternals so plain elements never invoke native attachInternals", () => {
    let nativeAttachInternalsCalls = 0;

    const fakeElement = {
      attachInternals() {
        nativeAttachInternalsCalls += 1;
        throw new Error("NotSupportedError: attachInternals is only valid on custom elements");
      },
    } as unknown as HTMLElement;

    const flow = createSpeedNumberFlow(fakeElement, {
      timing: POPUP_SPEED_TIMING,
      animated: false,
    });

    assert.equal(nativeAttachInternalsCalls, 0);
    assert.equal(flow.animated, false);
    assert.deepEqual(flow.transformTiming, POPUP_SPEED_TIMING);
    assert.deepEqual(flow.spinTiming, POPUP_SPEED_TIMING);
    assert.deepEqual(flow.opacityTiming, SPEED_OPACITY_TIMING);
    assert.equal(flow.respectMotionPreference, true);

    const stubbedInternals = (
      fakeElement as unknown as {
        _internals: { role: string | null; ariaLabel: string | null };
        attachInternals: () => { role: string | null; ariaLabel: string | null };
      }
    ).attachInternals();
    assert.equal(nativeAttachInternalsCalls, 0);
    assert.equal(stubbedInternals.role, null);
    assert.equal(stubbedInternals.ariaLabel, null);

    // Calling attachNumberFlowHost again is idempotent and preserves existing state.
    const sameFlow = attachNumberFlowHost(fakeElement);
    assert.equal(sameFlow, flow);

    const updated = createSpeedNumberFlow(fakeElement, {
      timing: INDICATOR_SPEED_TIMING,
      animated: true,
    });
    assert.equal(updated, flow);
    assert.equal(updated.animated, true);
    assert.deepEqual(updated.transformTiming, INDICATOR_SPEED_TIMING);
  });
});
