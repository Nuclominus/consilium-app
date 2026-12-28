/* global AudioWorkletProcessor, registerProcessor */
const SIZE = 2048;

class Tap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(SIZE);
    this.filled = 0;
    this.port.onmessage = () => {
      this.port.postMessage(this.buffer.slice(0, this.filled));
      this.port.postMessage(null);
      this.filled = 0;
    };
  }

  process([input]) {
    const samples = input[0];
    if (!samples) return true;
    for (const s of samples) {
      this.buffer[this.filled++] = s;
      if (this.filled < SIZE) continue;
      this.port.postMessage(this.buffer);
      this.buffer = new Float32Array(SIZE);
      this.filled = 0;
    }
    return true;
  }
}

registerProcessor("consilium-tap", Tap);
