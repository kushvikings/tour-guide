export class AudioNarrator {
  constructor(onStateChange) {
    this.onStateChange = onStateChange;
    this.utterance = null;
    this.playing = false;
    this.paused = false;
    this.token = 0;
    this.progress = 0;
    this.statusText = 'Browser voice narration';
    this.speed = 1;
    this.voiceURI = '';
    this.progressTimer = null;
    this.totalChars = 0;
    this.startedAt = 0;
    this.estimatedMs = 1;
    this.currentStoryId = null;
  }

  get supported() {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  getVoices() {
    if (!this.supported) return [];
    const voices = window.speechSynthesis.getVoices() || [];
    const english = voices.filter((v) => /^en(-|_|$)/i.test(v.lang));
    return english.length ? english : voices;
  }

  setSpeed(speed) {
    this.speed = Number(speed) || 1;
  }

  setVoice(voiceURI) {
    this.voiceURI = voiceURI || '';
  }

  emit() {
    this.onStateChange?.({
      playing: this.playing,
      paused: this.paused,
      progress: this.progress,
      statusText: this.statusText,
      storyId: this.currentStoryId,
      supported: this.supported,
    });
  }

  clearTimer() {
    if (this.progressTimer) {
      clearInterval(this.progressTimer);
      this.progressTimer = null;
    }
  }

  stop(statusText = 'Browser voice narration') {
    this.token++;
    this.clearTimer();
    if (this.supported) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore browser cancel quirk
      }
    }
    this.utterance = null;
    this.playing = false;
    this.paused = false;
    this.progress = 0;
    this.statusText = statusText;
    this.emit();
  }

  toggle(story, onFinished) {
    if (!story) return;
    if (!this.supported) {
      this.statusText = 'Voice unavailable in this browser';
      this.emit();
      return false;
    }

    if (this.playing && !this.paused && this.currentStoryId === story.id) {
      window.speechSynthesis.pause();
      this.paused = true;
      this.statusText = 'Narration paused';
      this.clearTimer();
      this.emit();
      return true;
    }

    if (this.paused && this.currentStoryId === story.id) {
      window.speechSynthesis.resume();
      this.paused = false;
      this.statusText = 'Playing · Browser voice';
      this.startProgressTimer(this.token);
      this.emit();
      return true;
    }

    this.play(story, onFinished);
    return true;
  }

  play(story, onFinished) {
    if (!story || !this.supported) return;
    this.stop('Preparing narration…');
    const myToken = this.token;
    const script = `${story.title}. ${story.text}`;
    this.currentStoryId = story.id;
    this.totalChars = Math.max(1, script.length);
    const words = script.trim().split(/\s+/).length;
    this.estimatedMs = Math.max(4000, ((words / 2.55) / this.speed) * 1000);
    this.startedAt = Date.now();
    this.progress = 0;

    const u = new SpeechSynthesisUtterance(script);
    u.lang = 'en-US';
    u.rate = this.speed;
    if (this.voiceURI) {
      const match = this.getVoices().find((v) => v.voiceURI === this.voiceURI);
      if (match) u.voice = match;
    }

    let gotBoundary = false;
    u.onboundary = (e) => {
      if (myToken !== this.token) return;
      if (typeof e.charIndex === 'number') {
        gotBoundary = true;
        this.progress = Math.min(1, e.charIndex / this.totalChars);
        this.emit();
      }
    };

    u.onend = () => {
      if (myToken !== this.token) return;
      this.clearTimer();
      this.playing = false;
      this.paused = false;
      this.progress = 1;
      this.utterance = null;
      this.statusText = 'Story finished';
      this.emit();
      onFinished?.();
    };

    u.onerror = (e) => {
      if (myToken !== this.token) return;
      this.clearTimer();
      this.playing = false;
      this.paused = false;
      this.utterance = null;
      if (e.error !== 'canceled' && e.error !== 'interrupted') {
        this.statusText = 'Voice unavailable in this browser';
      } else {
        this.statusText = 'Browser voice narration';
      }
      this.emit();
    };

    this.utterance = u;
    this.playing = true;
    this.paused = false;
    this.statusText = 'Playing · Browser voice';
    this.emit();

    this.startProgressTimer(myToken, () => gotBoundary);
    window.speechSynthesis.speak(u);
  }

  startProgressTimer(myToken, hasBoundary = () => false) {
    this.clearTimer();
    this.progressTimer = setInterval(() => {
      if (myToken !== this.token || !this.playing || this.paused) {
        this.clearTimer();
        return;
      }
      if (!hasBoundary()) {
        const elapsed = Date.now() - this.startedAt;
        this.progress = Math.min(0.96, elapsed / this.estimatedMs);
        this.emit();
      }
    }, 350);
  }
}
