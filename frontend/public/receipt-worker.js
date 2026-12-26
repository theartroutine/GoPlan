import { createOCREngine } from "/receipt-ocr/0.11.0/lib.js";

self.onmessage = async ({ data }) => {
  try {
    const [engine, model] = await Promise.all([
      createOCREngine(),
      fetch(data.vietnamese ? "/receipt-ocr/vie" : "/receipt-ocr/eng"),
    ]);
    if (!model.ok) throw new Error();
    engine.loadModel(await model.arrayBuffer());
    engine.loadImage(data.image);
    self.postMessage(engine.getText().slice(0, 16000));
  } catch {
    self.postMessage(null);
  }
};
