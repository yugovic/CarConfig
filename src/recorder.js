// キャンバスの録画。MediaRecorder で描画結果を動画ファイルにする。

// 優先順。共有しやすい mp4 を先に試し、使えなければ webm にする
const MIME_CANDIDATES = [
    'video/mp4;codecs=avc1.640033',
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4;codecs=avc1',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm'
];

function supportedTypes() {
    if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return [];
    return MIME_CANDIDATES.filter(type => MediaRecorder.isTypeSupported(type));
}

export function isRecordingSupported(canvas) {
    return typeof canvas?.captureStream === 'function' && supportedTypes().length > 0;
}

export class CanvasRecorder {
    constructor(canvas, { fps = 30, bitrate = 12_000_000 } = {}) {
        this.canvas = canvas;
        this.fps = fps;
        this.bitrate = bitrate;
        this.mimeType = supportedTypes()[0] ?? '';
        this.recorder = null;
        this.stream = null;
        this.chunks = [];
        this.error = null;
        this._stopped = null;
    }

    get recording() {
        return this.recorder?.state === 'recording';
    }

    get extension() {
        return this.mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';
    }

    /** 録画を始める。非対応や開始失敗のときは例外を投げる */
    start() {
        if (this.recorder) throw new Error('すでに録画中です');
        if (!isRecordingSupported(this.canvas)) throw new Error('このブラウザは録画に対応していません');

        this.chunks = [];
        this.error = null;
        this.stream = this.canvas.captureStream(this.fps);

        // 対応と答えても実際には開始できない形式があるため、順に試す
        let lastError = null;
        for (const mimeType of supportedTypes()) {
            try {
                const recorder = new MediaRecorder(this.stream, { mimeType, videoBitsPerSecond: this.bitrate });
                this._attach(recorder);
                recorder.start(1000);
                this.recorder = recorder;
                this.mimeType = recorder.mimeType || mimeType;
                return;
            } catch (error) {
                lastError = error;
            }
        }
        this._release();
        throw new Error('録画を開始できませんでした', { cause: lastError });
    }

    _attach(recorder) {
        this._stopped = new Promise(resolve => {
            recorder.addEventListener('stop', resolve, { once: true });
            // エラー時も stop が続くはずだが、来ないブラウザに備えてここでも終える
            recorder.addEventListener('error', event => {
                this.error = event.error ?? new Error('録画中にエラーが発生しました');
                setTimeout(resolve, 500);
            }, { once: true });
        });
        recorder.addEventListener('dataavailable', event => {
            if (event.data?.size > 0) this.chunks.push(event.data);
        });
    }

    /** 録画を終えて Blob を返す。途中でエラーが起きた場合や中身が空の場合は例外を投げる */
    async stop() {
        const { recorder } = this;
        if (!recorder) throw new Error('録画が開始されていません');
        try {
            if (recorder.state !== 'inactive') recorder.stop();
            await this._stopped;
            if (this.error) throw new Error('録画に失敗しました', { cause: this.error });
            const blob = new Blob(this.chunks, { type: this.mimeType.split(';')[0] });
            if (blob.size === 0) throw new Error('録画データが空でした');
            return blob;
        } finally {
            this._release();
        }
    }

    _release() {
        this.stream?.getTracks().forEach(track => track.stop());
        this.stream = null;
        this.recorder = null;
        this.chunks = [];
    }

    /** ファイルとして保存する。拡張子がなければ補う */
    download(blob, filename = 'car-movie') {
        if (!blob || blob.size === 0) throw new Error('保存する録画データがありません');
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = /\.(mp4|webm)$/i.test(filename) ? filename : `${filename}.${this.extension}`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        // すぐ破棄すると保存が始まらないブラウザがある
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
}
