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
    localCaptions: false,   // local Whisper in place of YouTube's own captions
    nsfwHighlight: '#FF2D2D',   // only used while local captions are on
    hideUpcoming: true,
    // put the real words back where YouTube censored them (uses the local model)
    recoverSwears: true,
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

  function withDefaults(style) {
    return Object.assign({}, DEFAULTS, style || {});
  }

  globalThis.WordPunchDefaults = { DEFAULTS, PRESETS, ANIMATIONS, withDefaults };
})();
