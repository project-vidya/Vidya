/**
 * The sky behind the top bar, one small program for the graphics chip. `hour` is the time on the phone (0 to 24):
 * day from 6 to 18 with clouds, birds and sun rays, night with stars, a planet and shooting stars.
 * The sun or the planet is at `spot`. The colours stay dark enough for white text.
 */
export const sky = `
uniform float2 size;
uniform float2 spot;
uniform float time;
uniform float hour;

float hash(float2 p) {
  p = fract(p * float2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(float2 p) {
  float2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + float2(1, 0)), f.x), mix(hash(i + float2(0, 1)), hash(i + float2(1, 1)), f.x), f.y);
}
float cloud(float2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { v += a * noise(p); p = float2(1.62 * p.x - 1.22 * p.y, 1.22 * p.x + 1.62 * p.y) + 17.1; a *= 0.5; }
  return v;
}
// A bird from the front: two bent wings that get thinner to the tip, and a small body
float bird(float2 p, float2 at, float s, float beat) {
  float2 q = (p - at) / s;
  q.y += 0.12 * sin(beat);
  float x = abs(q.x), lift = 0.25 + 0.75 * sin(beat);
  float wing = abs(q.y + lift * (1.5 * x - 1.25 * x * x) - 0.05 * x);
  float wings = (1.0 - smoothstep(0.0, 0.09, wing - 0.13 * (1.0 - x) * (0.4 + x))) * (1.0 - smoothstep(0.92, 1.0, x));
  return max(wings, 1.0 - smoothstep(0.75, 1.1, length(q * float2(6.5, 5.0) - float2(0.0, 0.25))));
}
// A cloud like an icon: three round heads on a flat base. Below 0 is inside
float cloudIcon(float2 p) {
  float2 base = abs(p - float2(0.0, 0.18)) - float2(0.72, 0.0);
  float d = length(max(base, 0.0)) - 0.24;
  d = min(d, length(p - float2(-0.38, -0.04)) - 0.32);
  d = min(d, length(p - float2(0.10, -0.20)) - 0.44);
  return min(d, length(p - float2(0.52, 0.0)) - 0.30);
}

float3 day(float2 p, float2 uv) {
  float3 col = float3(0.13, 0.54, 0.90);

  // A small sun with single rays. They grow out and come back, one after the other
  float2 d = p - spot;
  float r = length(d);
  float part = 6.2832 / 12.0, a = atan(d.y, d.x) + time * 0.10, n = floor(a / part + 0.5);
  float2 ray = r * float2(cos(a - n * part), sin(a - n * part));
  float tip = 32.0 + 13.0 * (1.0 + sin(time * 1.7 + mod(n + 12.0, 12.0) * 2.0944));
  float beam = length(float2(ray.x - clamp(ray.x, 26.0, tip), ray.y)) - 1.9;
  // Not exp(-max(...)): the chip in the test phone (Realme) gets that wrong and colours the whole sky
  col = mix(col, float3(1.0, 0.98, 0.88), 0.32 * (1.0 - smoothstep(14.0, 58.0, r)));
  col = mix(col, float3(1.0, 0.84, 0.22), 1.0 - smoothstep(-0.7, 0.7, beam));
  col = mix(col, float3(1.0, 0.80, 0.12), 1.0 - smoothstep(16.3, 17.7, r));

  // Clouds go both ways. On every trip each one has another height, size and speed
  for (int i = 0; i < 6; i++) {
    float k = float(i), way = mod(k, 2.0) * 2.0 - 1.0;
    float trip = time * (0.020 + 0.012 * hash(float2(k, 3.0))) + hash(float2(k, 9.0)) + k * 0.37;
    float now = fract(trip), luck = hash(float2(k, floor(trip)));
    float big = 17.0 + 15.0 * luck;
    float x = mix(-60.0, size.x + 60.0, way > 0.0 ? now : 1.0 - now);
    float y = size.y * (0.10 + 0.76 * fract(luck * 7.13 + k * 0.29)) + 3.0 * sin(time * 0.5 + k);
    float shape = cloudIcon((p - float2(x, y)) / big) * big;
    // Fainter behind the white text on the left
    float seen = mix(0.94, 0.26, smoothstep(0.36, 0.46, uv.y) * (1.0 - smoothstep(0.62, 0.80, uv.x)));
    col = mix(col, float3(1.0), seen * (1.0 - smoothstep(-0.7, 0.7, shape)));
  }
  // A small flock, one ahead and the others behind
  for (int i = 0; i < 5; i++) {
    float n = float(i), side = abs(n - 2.0);
    float2 place = float2(mod(time * 15.0, size.x + 240.0) - 60.0 - side * 21.0, 0.36 * size.y + (n - 2.0) * 11.0 + 6.0 * sin(time * 0.45 + n * 0.6));
    // Some beats, then a glide
    float glide = smoothstep(-0.2, 0.5, sin(time * 0.8 + n * 1.1));
    col = mix(col, float3(0.05, 0.08, 0.15), 0.9 * bird(p, place, 11.0 - side * 1.6, mix(0.35, time * 7.0 + n * 1.9, glide)));
  }
  return col;
}

float3 stars(float2 p, float cell, float many) {
  float2 id = floor(p / cell);
  float n = hash(id + 3.7);
  float2 at = (id + 0.2 + 0.6 * float2(hash(id + 1.3), hash(id + 8.1))) * cell;
  float2 d = abs(p - at);
  float blink = pow(0.5 + 0.5 * sin(time * (0.8 + 2.4 * n) + n * 40.0), 2.0);
  float size = 0.45 + 0.75 * hash(id + 5.5);
  float dot1 = 1.0 - smoothstep(size * 0.5, size + 0.4, length(d));
  float cross1 = max(0.0, 1.0 - d.x * d.y * 6.0) * exp(-(d.x + d.y) * 0.75) * step(0.93, hash(id + 2.2));
  return step(1.0 - many, n) * (dot1 * (0.35 + 0.65 * blink) + cross1 * blink) * mix(float3(0.75, 0.85, 1.0), float3(1.0, 0.9, 0.75), hash(id + 9.9));
}
float3 night(float2 p, float2 uv) {
  float3 col = mix(float3(0.008, 0.01, 0.025), float3(0.03, 0.045, 0.11), uv.y);
  float dust = cloud(p / 90.0 + float2(time * 0.012, 4.0));
  col += float3(0.10, 0.09, 0.26) * smoothstep(0.45, 0.85, dust) + float3(0.02, 0.09, 0.16) * smoothstep(0.5, 0.9, cloud(p / 60.0 - time * 0.01));
  col += stars(p + float2(time * 0.35, 0.0), 13.0, 0.5) + stars(p + float2(time * 0.7, 40.0), 31.0, 0.6);
  // Big planet with a ring
  float2 at = spot + float2(0.0, 2.0 * sin(time * 0.3));
  float2 q = (p - at) / 23.0;
  float2 k = float2(q.x * 0.93 + q.y * 0.37, (-q.x * 0.37 + q.y * 0.93) * 3.6);
  float ring = length(k), r = length(q);
  float band = smoothstep(1.30, 1.38, ring) * (1.0 - smoothstep(2.0, 2.08, ring)) * (0.55 + 0.45 * sin(ring * 26.0));
  float light = clamp(dot(float3(q, sqrt(max(0.0, 1.0 - r * r))), normalize(float3(0.55, -0.6, 0.6))), 0.0, 1.0);
  float stripe = 0.75 + 0.25 * sin(k.y * 3.2 + 1.6 * noise(q * 3.0 + time * 0.08));
  float ball = 1.0 - smoothstep(0.96, 1.02, r);
  float front = step(0.0, k.y);
  col = mix(col, float3(0.62, 0.68, 0.85), 0.75 * band * (1.0 - ball * (1.0 - front)) * (1.0 - front));
  col = mix(col, float3(0.92, 0.62, 0.38) * stripe * (0.06 + 1.05 * light), ball);
  col = mix(col, float3(0.72, 0.78, 0.95), 0.8 * band * front);
  col += float3(0.35, 0.3, 0.5) * 0.18 * (1.0 - smoothstep(0.9, 2.0, r)) * (1.0 - ball);
  // A small blue one far away
  float2 s = (p - float2(size.x * 0.5, 0.2 * size.y)) / 5.5;
  float sr = length(s);
  float lit = clamp(dot(float3(s, sqrt(max(0.0, 1.0 - sr * sr))), normalize(float3(0.6, -0.4, 0.5))), 0.0, 1.0);
  col = mix(col, float3(0.35, 0.62, 1.0) * (0.08 + lit), 1.0 - smoothstep(0.9, 1.05, sr));
  // A shooting star every eight seconds, each time at another place
  float turn = floor(time / 8.0), t = fract(time / 8.0) * 8.0;
  float2 dir = normalize(float2(1.0, 0.34));
  float2 from = float2(size.x * 0.75 * hash(float2(turn, 2.0)), size.y * 0.35 * hash(float2(turn, 7.0)));
  float2 e = p - from - dir * t * 260.0;
  float along = dot(e, dir), off = abs(dot(e, float2(-dir.y, dir.x)));
  col += float3(0.9, 0.95, 1.0) * step(along, 0.0) * exp(along / 26.0) * (1.0 - smoothstep(0.3, 1.5, off)) * (1.0 - smoothstep(0.7, 1.1, t));
  return col;
}

half4 main(float2 p) {
  float2 uv = p / size;
  float3 col = hour >= 6.0 && hour < 18.0 ? day(p, uv) : night(p, uv);
  return half4(half3(clamp(col, 0.0, 1.0)), 1.0);
}`;
