import { mediaCipher } from "../live/media-crypto";

interface Frame {
  data: ArrayBuffer;
}

interface TransformEvent extends Event {
  transformer: {
    options: { key: Uint8Array; send: boolean };
    readable: ReadableStream<Frame>;
    writable: WritableStream<Frame>;
  };
}

self.addEventListener("rtctransform", (event: Event) => {
  const { options, readable, writable } = (event as TransformEvent).transformer;
  const cipher = mediaCipher(options.key);
  const transform = new TransformStream<Frame, Frame>({
    transform(frame, controller) {
      try {
        frame.data = options.send ? cipher.seal(frame.data) : cipher.open(frame.data);
        controller.enqueue(frame);
      } catch (error) {
        // Invalid incoming frames are dropped. Never forward the original bytes.
        // An outbound crypto failure stops the stream rather than sending clear media.
        if (options.send) controller.error(error);
      }
    },
  });
  void readable
    .pipeThrough(transform)
    .pipeTo(writable)
    .catch(() => self.postMessage({ kind: "media-crypto-failed" }));
});
