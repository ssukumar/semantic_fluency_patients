/**
 * pcm_worklet.js
 * --------------
 * AudioWorkletProcessor that downsamples incoming microphone audio
 * (typically 48 kHz or 44.1 kHz) to 16 kHz mono Int16 PCM and posts
 * 1024-sample (~64 ms) transferable ArrayBuffers to the main thread.
 */

class PCM16kWorkletProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.targetSampleRate = 16000;
        this.chunkSamples = 1024; // 64 ms at 16 kHz
        this.outBuffer = new Int16Array(this.chunkSamples);
        this.outIndex = 0;
        this.resamplePos = 0;
        this.prevSample = 0;
    }

    process(inputs) {
        const input = inputs[0];
        if (!input || !input[0] || input[0].length === 0) {
            return true;
        }

        const channelData = input[0];
        const ratio = sampleRate / this.targetSampleRate;
        const len = channelData.length;

        while (this.resamplePos < len) {
            const idx = Math.floor(this.resamplePos);
            const frac = this.resamplePos - idx;
            const s0 = idx === 0 ? this.prevSample : channelData[idx - 1];
            const s1 = channelData[idx];
            const sample = s0 + (s1 - s0) * frac;

            const clamped = Math.max(-1, Math.min(1, sample));
            this.outBuffer[this.outIndex++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7FFF;

            if (this.outIndex >= this.chunkSamples) {
                const payload = this.outBuffer.slice(0);
                this.port.postMessage(payload.buffer, [payload.buffer]);
                this.outIndex = 0;
            }

            this.resamplePos += ratio;
        }

        this.prevSample = channelData[len - 1];
        this.resamplePos -= len;
        return true;
    }
}

registerProcessor('pcm-16k-worklet', PCM16kWorkletProcessor);
