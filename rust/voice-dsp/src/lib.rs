#![no_std]

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

fn finite(x: f32, fallback: f32) -> f32 {
    if x.is_finite() {
        x
    } else {
        fallback
    }
}

// Exponent seed followed by Newton refinement, without a libm import.
fn rms(power: f32) -> f32 {
    if power < 1e-30 {
        return 0.0;
    }
    let mut y = f32::from_bits((power.to_bits() >> 1) + 0x1fc00000);
    for _ in 0..3 {
        y = 0.5 * (y + power / y)
    }
    y
}

fn db(x: f32) -> f32 {
    let bits = x.max(1e-6).to_bits();
    let m = f32::from_bits((bits & 0x7fffff) | 0x3f800000);
    let z = (m - 1.0) / (m + 1.0);
    let t = z * z;
    6.0206 * ((bits >> 23) as f32 - 127.0)
        + 17.37178 * z * (1.0 + t * (1.0 / 3.0 + t * (0.2 + t / 7.0)))
}

// Trapezoidal state-variable biquad. All three outputs share two integrators.
struct Filter {
    g: f32,
    k: f32,
    a: f32,
    s: f32,
    t: f32,
}
impl Filter {
    fn new(hz: f32, rate: f32, k: f32) -> Self {
        // Prewarp tan(pi*f/fs) via a continued fraction (argument <= 0.747).
        let x = core::f64::consts::PI * hz as f64 / rate as f64;
        let mut d = 13.0;
        for n in (0..6).rev() {
            d = (2 * n + 1) as f64 - x * x / d
        }
        let g = (x / d) as f32;
        Self {
            g,
            k,
            a: 1.0 / (1.0 + g * (g + k)),
            s: 0.0,
            t: 0.0,
        }
    }
    fn tick(&mut self, x: f32) -> (f32, f32, f32) {
        let high = (x - self.t - (self.g + self.k) * self.s) * self.a;
        let band = self.s + self.g * high;
        let low = self.t + self.g * band;
        self.s = 2.0 * band - self.s;
        self.t = 2.0 * low - self.t;
        (high, self.k * band, low)
    }
}

struct Engine {
    rate: f32,
    enabled: bool,
    strength: f32,
    target: f32,
    hp: Filter,
    lower: Filter,
    upper: Filter,
    presence: Filter,
    power: f32,
    voice: f32,
    noise: f32,
    hold: u32,
    nr: f32,
    gain: f32,
    activity: f32,
    input: f32,
    output: f32,
}
impl Engine {
    fn new(rate: f32) -> Self {
        let k = core::f32::consts::SQRT_2;
        Self {
            rate,
            enabled: true,
            strength: 1.0,
            target: 0.125,
            hp: Filter::new(85.0, rate, k),
            lower: Filter::new(190.0, rate, k),
            upper: Filter::new(3800.0, rate, k),
            presence: Filter::new(2400.0, rate, 0.8),
            power: 0.0,
            voice: 0.0,
            noise: 0.002,
            hold: 0,
            nr: 1.0,
            gain: 1.0,
            activity: 0.0,
            input: 0.0,
            output: 0.0,
        }
    }
    fn clear(&mut self) {
        *self = Self {
            enabled: self.enabled,
            strength: self.strength,
            target: self.target,
            ..Self::new(self.rate)
        }
    }
    fn sample(&mut self, x: f32) -> f32 {
        let y = self.hp.tick(x).0;
        let band = self.upper.tick(self.lower.tick(y).0).2;
        let ms = 1000.0 / self.rate;
        self.power += (y * y - self.power) * ms / 8.0;
        self.voice += (band * band - self.voice) * ms / 8.0;
        let env = rms(self.power);
        let speech = rms(self.voice);
        let snr = speech / (self.noise + 1e-6);
        let active = self.voice > 0.55 * self.power && snr >= 2.5 && env > 0.004;
        if active {
            self.hold = (self.rate * 0.140) as u32;
        } else {
            self.hold = self.hold.saturating_sub(1);
            let tau = if env < self.noise { 50.0 } else { 250.0 };
            self.noise += (env.max(0.0001) - self.noise) * ms / tau;
        }
        let floor = 1.0 - 0.86 * self.strength;
        let desired = if active {
            (1.0 - self.strength / (snr * snr)).max(floor)
        } else if self.hold > 0 {
            self.nr
        } else {
            floor
        };
        self.nr += (desired - self.nr) * ms / if desired > self.nr { 3.0 } else { 85.0 };
        self.activity +=
            ((active as u8 as f32) - self.activity) * ms / if active { 3.0 } else { 15.0 };
        let bright = y + 0.23027 * self.activity * self.presence.tick(y).1;
        let post = env * self.nr;
        let makeup = if active && post > 0.004 && post >= 2.5 * self.noise {
            (self.target / post).clamp(0.316, 5.01)
        } else {
            1.0
        };
        let tau = if !active {
            5.0
        } else if makeup < self.gain {
            25.0
        } else {
            180.0
        };
        self.gain += (makeup - self.gain) * ms / tau;
        let v = finite(bright * self.nr * self.gain, 0.0);
        let excess = v.abs() - 0.72;
        if excess <= 0.0 {
            v
        } else {
            (0.72 + 0.171 * excess / (0.171 + excess))
                .min(0.891)
                .copysign(v)
        }
    }
}

// One single-threaded WASM instance per microphone. No imports can reenter
// an export. The host only accesses the sample arrays between calls.
const N: usize = 1024;
static mut INPUT: [f32; N] = [0.0; N];
static mut OUTPUT: [f32; N] = [0.0; N];
static mut STATE: Option<Engine> = None;
fn engine() -> &'static mut Engine {
    unsafe { (&mut *core::ptr::addr_of_mut!(STATE)).get_or_insert_with(|| Engine::new(48000.0)) }
}

#[no_mangle]
pub extern "C" fn dsp_init(rate: f32) {
    *engine() = Engine::new(if (16000.0..=96000.0).contains(&rate) {
        rate
    } else {
        48000.0
    });
}
#[no_mangle]
pub extern "C" fn dsp_reset() {
    engine().clear()
}
#[no_mangle]
pub extern "C" fn dsp_set_enabled(on: u32) {
    let e = engine();
    if e.enabled != (on != 0) {
        e.enabled = on != 0;
        e.clear()
    }
}
#[no_mangle]
pub extern "C" fn dsp_set_params(strength: f32, target: f32) {
    let e = engine();
    e.strength = finite(strength, 1.0).clamp(0.0, 1.0);
    e.target = finite(target, 0.125).clamp(0.001, 0.891);
}
#[no_mangle]
pub extern "C" fn dsp_get_input_ptr() -> *mut f32 {
    core::ptr::addr_of_mut!(INPUT).cast()
}
#[no_mangle]
pub extern "C" fn dsp_get_output_ptr() -> *const f32 {
    core::ptr::addr_of!(OUTPUT).cast()
}
#[no_mangle]
pub extern "C" fn dsp_process_block(count: usize) -> usize {
    let n = count.min(N);
    let e = engine();
    let (mut a, mut b) = (0.0f64, 0.0f64);
    for i in 0..n {
        let x = finite(unsafe { INPUT[i] }, 0.0);
        let y = if e.enabled {
            e.sample(x.clamp(-16.0, 16.0))
        } else {
            x
        };
        unsafe { OUTPUT[i] = y }
        a += (x as f64) * (x as f64);
        b += (y as f64) * (y as f64);
    }
    let level = |sum: f64| {
        let p = sum / n.max(1) as f64;
        if p > 1e36 {
            rms((p * 1e-40) as f32) * 1e20
        } else {
            rms(p as f32)
        }
    };
    e.input = finite(level(a), f32::MAX);
    e.output = finite(level(b), f32::MAX);
    n
}
#[no_mangle]
pub extern "C" fn dsp_get_input_rms() -> f32 {
    engine().input
}
#[no_mangle]
pub extern "C" fn dsp_get_output_rms() -> f32 {
    engine().output
}
#[no_mangle]
pub extern "C" fn dsp_get_noise_floor_db() -> f32 {
    db(engine().noise)
}
#[no_mangle]
pub extern "C" fn dsp_get_gain_db() -> f32 {
    db(engine().gain)
}
#[no_mangle]
pub extern "C" fn dsp_get_reduction_db() -> f32 {
    (-db(engine().nr)).max(0.0)
}
#[no_mangle]
pub extern "C" fn dsp_get_speech_prob() -> f32 {
    engine().activity
}
