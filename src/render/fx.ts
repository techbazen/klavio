/** Lightweight particle + floating-label system for hit feedback (canvas, pooled). */

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
}

interface FloatText {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
  max: number;
  size: number;
}

interface Ring {
  x: number;
  y: number;
  color: string;
  life: number;
  max: number;
  w: number;
}

export class Fx {
  private parts: Particle[] = [];
  private texts: FloatText[] = [];
  private rings: Ring[] = [];
  reduceMotion = false;

  burst(x: number, y: number, color: string, count = 14, spread = 1) {
    if (this.reduceMotion) count = Math.min(count, 4);
    for (let i = 0; i < count; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 0.9 * spread;
      const sp = 140 + Math.random() * 260;
      this.parts.push({
        x: x + (Math.random() - 0.5) * 10,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: 0,
        max: 0.32 + Math.random() * 0.25,
        size: 1.6 + Math.random() * 2.4,
        color,
      });
    }
    if (this.parts.length > 600) this.parts.splice(0, this.parts.length - 600);
  }

  ring(x: number, y: number, color: string, w = 40) {
    this.rings.push({ x, y, color, life: 0, max: 0.35, w });
    if (this.rings.length > 40) this.rings.shift();
  }

  label(x: number, y: number, text: string, color: string, size = 15) {
    this.texts.push({ x, y, text, color, life: 0, max: 0.75, size });
    if (this.texts.length > 30) this.texts.shift();
  }

  clear() {
    this.parts.length = 0;
    this.texts.length = 0;
    this.rings.length = 0;
  }

  get active(): boolean {
    return this.parts.length + this.texts.length + this.rings.length > 0;
  }

  step(dt: number) {
    const g = 620;
    for (const p of this.parts) {
      p.life += dt;
      p.vy += g * dt;
      p.vx *= 1 - 1.8 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    this.parts = this.parts.filter((p) => p.life < p.max);
    for (const t of this.texts) {
      t.life += dt;
      t.y -= 38 * dt;
    }
    this.texts = this.texts.filter((t) => t.life < t.max);
    for (const r of this.rings) r.life += dt;
    this.rings = this.rings.filter((r) => r.life < r.max);
  }

  draw(ctx: CanvasRenderingContext2D, fontFamily: string) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const r of this.rings) {
      const k = r.life / r.max;
      ctx.globalAlpha = (1 - k) * 0.7;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 3 * (1 - k) + 1;
      ctx.beginPath();
      ctx.ellipse(r.x, r.y, r.w * (0.4 + k * 0.9), r.w * (0.14 + k * 0.3), 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (const p of this.parts) {
      const k = p.life / p.max;
      ctx.globalAlpha = 1 - k * k;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (1 - k * 0.5), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const t of this.texts) {
      const k = t.life / t.max;
      const pop = k < 0.15 ? 0.7 + (k / 0.15) * 0.45 : 1.15 - Math.min(0.15, (k - 0.15) * 0.6);
      ctx.globalAlpha = k > 0.6 ? 1 - (k - 0.6) / 0.4 : 1;
      ctx.font = `700 ${Math.round(t.size * pop)}px ${fontFamily}`;
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.strokeText(t.text, t.x, t.y);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, t.y);
    }
    ctx.restore();
  }
}
