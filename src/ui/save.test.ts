import { afterEach, expect, test } from "bun:test";
import { deleteRecording, openSink, unsavedInMemory } from "../record/storage";
import { saveOut } from "./save";
import { toasts } from "./toast";

afterEach(() => {
  for (const name of ["window", "document"]) Reflect.deleteProperty(globalThis, name);
});

test("a download may be cancelled: the recording is protected until the user has it", async () => {
  const link = { click: () => {}, remove: () => {} };
  Object.assign(globalThis, {
    window: {}, // no file picker
    document: { createElement: () => link, body: { append: () => {} } },
  });
  const name = "obscura-20261223-120000.mp4";
  const sink = await openSink(`${name}.part`, "video/mp4");
  await sink.write(new Uint8Array([1]));
  const { file } = await sink.close(name);
  expect(unsavedInMemory.value).toBe(true);

  await saveOut(name, () => file);
  expect(unsavedInMemory.value).toBe(true);

  toasts.value.at(-1)?.action?.run();
  expect(unsavedInMemory.value).toBe(false);
  await deleteRecording(name);
});
