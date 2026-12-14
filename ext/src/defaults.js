/* WordPunch — shared defaults and presets. Loaded by the content script and the popup. */
(function () {
  const DEFAULTS = {
    enabled: true,
    videosOn: true,
    shortsOn: true,
    preset: 'action',
    fontFamily: 'Montserrat',
    fontWeight: 900,
    fontSize: 52,
    color: '#FFFFFF',
    outlineWidth: 3,
    outlineColor: '#000000',
    shadowIntensity: 0.55,
    shadowOn: false,          // hard drop shadow, independent of the outline
    shadowX: 0,
    shadowY: 4,
    shadowBlur: 6,
    shadowOpacity: 55,        // percent, so the slider is an integer
    shadowColor: '#000000',
    backgroundColor: 'transparent',
    padding: 0,
    borderRadius: 0,
    letterSpacing: 0,
    lineHeight: 1.15,
    positionBottom: 12,
    animation: 'karaoke',
    animMs: 180,
    accentColor: '#FFD400',
    uppercase: true,
    linesShown: 1,
    langPref: 'auto',
    breakOnCapital: true,
    nsfwHighlight: '#FF2D2D',   // colour for a censored word WordPunch puts back or flags
    hideUpcoming: true,
    // put the real words back where YouTube censored them (uses the local model)
    recoverSwears: true,
    // when the model is silent or its answer is physically impossible, fill an obvious marker from
    // the caption's own context ("what the [_]"). Audio always wins when it heard something.
    recoverFromContext: true,
    // speaker colours: assigned in the order people first speak, adjustable in the panel
    speakers: { enabled: true, colors: ['#FFD400', '#4BC0FF'] },
    showSoundTags: false,
    // Timing trim, in milliseconds. Positive = triggered earlier so the animation lands sooner.
    // byAnim holds a per-animation trim; global shifts everything on top of it.
    sync: {
      global: 0,
      byAnim: { karaoke: 0, typewriter: 0, pop: 0, slide: 0, bounce: 0, none: 0 }
    }
  };

  const PRESETS = {
    action: {
      label: 'Action',
      fontFamily: 'Montserrat', fontWeight: 900, fontSize: 54, color: '#FFFFFF',
      outlineWidth: 4, outlineColor: '#000000', accentColor: '#FFD400', animation: 'karaoke',
      uppercase: true, shadowIntensity: 0.6, letterSpacing: 0, positionBottom: 12
    },
    neon: {
      label: 'Neon',
      fontFamily: 'Poppins', fontWeight: 800, fontSize: 50, color: '#E9FBFF',
      outlineWidth: 2, outlineColor: '#00E0FF', accentColor: '#FF2FD0', animation: 'karaoke',
      uppercase: true, shadowIntensity: 0.85, letterSpacing: 1, positionBottom: 12
    },
    bold: {
      label: 'Bold',
      fontFamily: 'Bebas Neue', fontWeight: 400, fontSize: 64, color: '#FFFFFF',
      outlineWidth: 4, outlineColor: '#000000', accentColor: '#FF3B30', animation: 'pop',
      uppercase: true, shadowIntensity: 0.5, letterSpacing: 1, positionBottom: 14
    },
    minimal: {
      label: 'Minimal',
      fontFamily: 'Inter', fontWeight: 600, fontSize: 34, color: '#FFFFFF',
      outlineWidth: 0, outlineColor: 'transparent', accentColor: '#FFFFFF', animation: 'none',
      uppercase: false, shadowIntensity: 0.35, letterSpacing: 0, positionBottom: 8
    },
    cinematic: {
      label: 'Cinematic',
      fontFamily: 'Playfair Display', fontWeight: 700, fontSize: 44, color: '#F5EFE0',
      outlineWidth: 1, outlineColor: '#000000', accentColor: '#D9B26A', animation: 'karaoke',
      uppercase: false, shadowIntensity: 0.7, letterSpacing: 0, positionBottom: 10
    },
    terminal: {
      label: 'Terminal',
      fontFamily: 'Roboto Mono', fontWeight: 700, fontSize: 36, color: '#B6FFB6',
      outlineWidth: 0, outlineColor: 'transparent', accentColor: '#00FF41', animation: 'typewriter',
      uppercase: false, shadowIntensity: 0.8, letterSpacing: 0, positionBottom: 10
    },

    /* ---- the wider set ---- */

    tiktok: {
      label: 'TikTok',
      fontFamily: 'Montserrat', fontWeight: 900, fontSize: 58, color: '#FFFFFF',
      outlineWidth: 5, outlineColor: '#000000', accentColor: '#25F4EE', animation: 'karaoke',
      uppercase: true, shadowIntensity: 0.7, letterSpacing: 0, positionBottom: 16
    },
    hormozi: {
      label: 'Hormozi',
      fontFamily: 'Anton', fontWeight: 400, fontSize: 62, color: '#FFFFFF',
      outlineWidth: 5, outlineColor: '#000000', accentColor: '#FFD400', animation: 'pop',
      uppercase: true, shadowIntensity: 0.65, letterSpacing: 1, positionBottom: 14
    },
    mrbeast: {
      label: 'MrBeast',
      fontFamily: 'Luckiest Guy', fontWeight: 400, fontSize: 56, color: '#FFFFFF',
      outlineWidth: 5, outlineColor: '#000000', accentColor: '#00D0FF', animation: 'bounce',
      uppercase: true, shadowIntensity: 0.6, letterSpacing: 0, positionBottom: 14
    },
    impact: {
      label: 'Impact',
      fontFamily: 'Oswald', fontWeight: 700, fontSize: 56, color: '#FFFFFF',
      outlineWidth: 4, outlineColor: '#000000', accentColor: '#FFCC00', animation: 'pop',
      uppercase: true, shadowIntensity: 0.55, letterSpacing: 0, positionBottom: 12
    },
    subtitle: {
      label: 'Subtitle',
      fontFamily: 'Roboto', fontWeight: 500, fontSize: 40, color: '#FFFFFF',
      outlineWidth: 2, outlineColor: '#000000', accentColor: '#FFFFFF', animation: 'none',
      uppercase: false, shadowIntensity: 0.8, letterSpacing: 0, positionBottom: 10
    },
    karaoke: {
      label: 'Karaoke',
      fontFamily: 'Raleway', fontWeight: 800, fontSize: 46, color: '#FFFFFF',
      outlineWidth: 3, outlineColor: '#000000', accentColor: '#FF4FA3', animation: 'karaoke',
      uppercase: false, shadowIntensity: 0.6, letterSpacing: 0, positionBottom: 12
    },
    glow: {
      label: 'Glow',
      fontFamily: 'Orbitron', fontWeight: 700, fontSize: 42, color: '#EAFBFF',
      outlineWidth: 0, outlineColor: 'transparent', accentColor: '#38E8FF', animation: 'karaoke',
      uppercase: true, shadowIntensity: 0.95, letterSpacing: 2, positionBottom: 12,
      shadowOn: true, shadowX: 0, shadowY: 0, shadowBlur: 18, shadowOpacity: 65, shadowColor: '#38E8FF'
    },
    chrome: {
      label: 'Chrome',
      fontFamily: 'Audiowide', fontWeight: 400, fontSize: 44, color: '#DCE6F2',
      outlineWidth: 2, outlineColor: '#23303F', accentColor: '#8FD8FF', animation: 'slide',
      uppercase: true, shadowIntensity: 0.85, letterSpacing: 2, positionBottom: 12,
      shadowOn: true, shadowX: 2, shadowY: 3, shadowBlur: 4, shadowOpacity: 80, shadowColor: '#0A1118'
    },
    comic: {
      label: 'Comic',
      fontFamily: 'Bangers', fontWeight: 400, fontSize: 58, color: '#FFE45E',
      outlineWidth: 4, outlineColor: '#1A1A1A', accentColor: '#FF6B2C', animation: 'pop',
      uppercase: true, shadowIntensity: 0.5, letterSpacing: 1, positionBottom: 14
    },
    handwritten: {
      label: 'Handwritten',
      fontFamily: 'Caveat', fontWeight: 700, fontSize: 50, color: '#FFFFFF',
      outlineWidth: 2, outlineColor: '#000000', accentColor: '#FFC7E0', animation: 'typewriter',
      uppercase: false, shadowIntensity: 0.6, letterSpacing: 0, positionBottom: 12
    },
    elegant: {
      label: 'Elegant',
      fontFamily: 'Cormorant Garamond', fontWeight: 600, fontSize: 42, color: '#FDF8F0',
      outlineWidth: 0, outlineColor: 'transparent', accentColor: '#C9A227', animation: 'none',
      uppercase: false, shadowIntensity: 0.75, letterSpacing: 1, positionBottom: 10
    },
    horror: {
      label: 'Horror',
      fontFamily: 'Creepster', fontWeight: 400, fontSize: 54, color: '#E8E8E8',
      outlineWidth: 3, outlineColor: '#000000', accentColor: '#B30000', animation: 'fade',
      uppercase: false, shadowIntensity: 0.95, letterSpacing: 1, positionBottom: 14,
      shadowOn: true, shadowX: 0, shadowY: 5, shadowBlur: 10, shadowOpacity: 75, shadowColor: '#7A0000'
    },
    retro: {
      label: 'Retro',
      fontFamily: 'Monoton', fontWeight: 400, fontSize: 44, color: '#FFD9A0',
      outlineWidth: 2, outlineColor: '#5A2A00', accentColor: '#FF8A3D', animation: 'slide',
      uppercase: true, shadowIntensity: 0.7, letterSpacing: 3, positionBottom: 12,
      shadowOn: true, shadowX: 3, shadowY: 3, shadowBlur: 6, shadowOpacity: 70, shadowColor: '#FF5E00'
    },
    pixel: {
      label: 'Pixel',
      fontFamily: 'Press Start 2P', fontWeight: 400, fontSize: 30, color: '#FFFFFF',
      outlineWidth: 2, outlineColor: '#000000', accentColor: '#6CFF5A', animation: 'typewriter',
      uppercase: true, shadowIntensity: 0.9, letterSpacing: 1, positionBottom: 12,
      shadowOn: true, shadowX: 3, shadowY: 3, shadowBlur: 0, shadowOpacity: 90, shadowColor: '#000000'
    },
    vhs: {
      label: 'VHS',
      fontFamily: 'VT323', fontWeight: 400, fontSize: 46, color: '#EFFBE6',
      outlineWidth: 0, outlineColor: 'transparent', accentColor: '#FF3B7B', animation: 'none',
      uppercase: true, shadowIntensity: 0.9, letterSpacing: 1, positionBottom: 10,
      shadowOn: true, shadowX: 2, shadowY: 0, shadowBlur: 6, shadowOpacity: 70, shadowColor: '#00E1FF'
    },
    news: {
      label: 'News',
      fontFamily: 'Merriweather', fontWeight: 700, fontSize: 38, color: '#0B0B0B',
      outlineWidth: 0, outlineColor: 'transparent', accentColor: '#C8102E', animation: 'none',
      uppercase: false, shadowIntensity: 0.2, letterSpacing: 0, positionBottom: 10,
      backgroundColor: '#FFFFFF', padding: 8, borderRadius: 4
    },
    candle: {
      label: 'Quiet',
      fontFamily: 'Lora', fontWeight: 500, fontSize: 36, color: '#F2E8D5',
      outlineWidth: 0, outlineColor: 'transparent', accentColor: '#E6C99A', animation: 'fade',
      uppercase: false, shadowIntensity: 0.8, letterSpacing: 0, positionBottom: 8
    },
    sport: {
      label: 'Sport',
      fontFamily: 'Teko', fontWeight: 600, fontSize: 52, color: '#FFFFFF',
      outlineWidth: 3, outlineColor: '#0A0A0A', accentColor: '#00FF6A', animation: 'slide',
      uppercase: true, shadowIntensity: 0.6, letterSpacing: 1, positionBottom: 14
    },
    stacked: {
      label: 'Stacked',
      fontFamily: 'Archivo Black', fontWeight: 400, fontSize: 50, color: '#FFFFFF',
      outlineWidth: 3, outlineColor: '#111111', accentColor: '#FF9F1C', animation: 'pop',
      uppercase: true, shadowIntensity: 0.55, letterSpacing: 0, positionBottom: 12
    },
    chromium: {
      label: 'Chromium',
      fontFamily: 'Bungee', fontWeight: 400, fontSize: 46, color: '#F7F9FC',
      outlineWidth: 4, outlineColor: '#14213D', accentColor: '#FCA311', animation: 'bounce',
      uppercase: true, shadowIntensity: 0.6, letterSpacing: 0, positionBottom: 14,
      shadowOn: true, shadowX: 0, shadowY: 6, shadowBlur: 8, shadowOpacity: 60, shadowColor: '#14213D'
    },
    soft: {
      label: 'Soft',
      fontFamily: 'Nunito', fontWeight: 800, fontSize: 44, color: '#FFFFFF',
      outlineWidth: 3, outlineColor: '#F2B5C8', accentColor: '#FFD7E3', animation: 'bounce',
      uppercase: false, shadowIntensity: 0.4, letterSpacing: 0, positionBottom: 12
    },
    classy: {
      label: 'Classy',
      fontFamily: 'Cinzel', fontWeight: 600, fontSize: 40, color: '#F6F1E4',
      outlineWidth: 1, outlineColor: '#1B1B1B', accentColor: '#C9A227', animation: 'fade',
      uppercase: true, shadowIntensity: 0.7, letterSpacing: 2, positionBottom: 12
    }
  };

  const ANIMATIONS = [
    { id: 'karaoke', label: 'Karaoke (word highlight)' },
    { id: 'typewriter', label: 'Typewriter (letter by letter)' },
    { id: 'pop', label: 'Word pop' },
    { id: 'slide', label: 'Word slide' },
    { id: 'bounce', label: 'Word bounce' },
    { id: 'none', label: 'None' }
  ];

  /**
   * The numeric keys a style has to have, and the default each falls back to.
   *
   * A style can arrive from an older build, a hand-edited style file or the localhost editor, carrying a
   * string, a null or a missing key. Un-coerced, `font-size:` came out as `font-size:undefinedpx`, the
   * browser painted the inherited size instead of the one that was set, and the panel drew a Size slider
   * that no longer matched anything — so moving it looked like it did nothing. Every style that enters
   * the popup or the overlay goes through here first, so one bad key can never wedge the size.
   */
  const LOOK_NUMBERS = {
    fontSize: [52, 1], fontWeight: [700, 100], outlineWidth: [3, 0], positionBottom: [12, 0],
    animMs: [180, 0], linesShown: [1, 1], letterSpacing: [0, -20], lineHeight: [1.15, 0.5],
    padding: [0, 0], shadowX: [0, -100], shadowY: [4, -100], shadowBlur: [6, 0], shadowOpacity: [55, 0]
  };

  function normalise(style) {
    const out = style && typeof style === 'object' ? style : {};
    Object.keys(LOOK_NUMBERS).forEach(function (key) {
      const pair = LOOK_NUMBERS[key];
      const raw = out[key];
      // An empty string or a null is not a zero: it is a value that was never really there, so it takes
      // the default rather than collapsing the control to the bottom of its range.
      const blank = raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '');
      const n = blank ? NaN : Number(raw);
      out[key] = Number.isFinite(n) && n >= pair[1] ? n : pair[0];
    });
    return out;
  }

  function withDefaults(style) {
    return normalise(Object.assign({}, DEFAULTS, style || {}));
  }

  globalThis.WordPunchDefaults = { DEFAULTS, PRESETS, ANIMATIONS, withDefaults, normalise, LOOK_NUMBERS };
})();
