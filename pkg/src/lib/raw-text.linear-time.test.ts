/** A stylesheet or script inlined in a page can be of any length: escaping it is one pass. */
import { describe, it } from "vitest";
import {
  expectLinearTime,
  LINEAR_TIME_TIMEOUT_MS,
  repeatTo,
} from "./linear-time.test-helper.ts";
import { scriptText, styleText } from "./raw-text.ts";

describe("raw text escaping takes linear time", () => {
  it.each(["</style>", "</style", "</", "<"])(
    "a stylesheet of %j",
    (unit) => expectLinearTime((n) => repeatTo(unit, n), 400_000, styleText),
    LINEAR_TIME_TIMEOUT_MS,
  );

  it.each(["</script>", "<!--<script>", "<!--", "<script", "</script", "<"])(
    "a script of %j",
    (unit) => expectLinearTime((n) => repeatTo(unit, n), 400_000, scriptText),
    LINEAR_TIME_TIMEOUT_MS,
  );
});
