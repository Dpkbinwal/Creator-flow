// Five scenes = one 60 s short (same script as spike S6). Times are seconds from scene start.
export const BRAND = {
  name: 'Demo Brand',
  background: '#0F172A',
  primary: '#6366F1',
  accent: '#F59E0B',
  text: '#F8FAFC',
  font: 'system-ui, "Segoe UI", Roboto, Arial, sans-serif',
};

export const SCENES = [
  {
    id: 'scene-1',
    duration: 10,
    lines: [
      { t: 0.3, text: 'Most people think a great morning starts with an alarm clock.' },
      { t: 4.6, text: 'Researchers found the opposite is often true.' },
    ],
    brief: 'Hook. A large alarm clock shape shakes, then gets crossed out as the second line lands. Bold headline treatment.',
  },
  {
    id: 'scene-2',
    duration: 12,
    lines: [
      { t: 0.2, text: 'Waking up at the same time every day matters far more than waking up early.' },
      { t: 5.5, text: 'Your body runs on an internal clock that loves routine.' },
    ],
    brief: 'A row of seven day markers lighting up one by one at the same position, then a circular clock dial with a steady glowing marker.',
  },
  {
    id: 'scene-3',
    duration: 12,
    lines: [
      { t: 0.2, text: 'When that rhythm stays steady, falling asleep becomes easier.' },
      { t: 4.4, text: 'Sunlight in the first hour tells your brain the day has begun.' },
      { t: 8.7, text: 'Even a short walk outside can lift your energy for hours.' },
    ],
    brief: 'A sun rises from the bottom with a warm gradient sky; an energy bar fills on the last line.',
  },
  {
    id: 'scene-4',
    duration: 12,
    lines: [
      { t: 0.2, text: 'Coffee works better when you wait a little before the first cup.' },
      { t: 4.2, text: 'Phones are the hidden thief of calm mornings.' },
      { t: 7.3, text: "Scrolling right after waking floods you with other people's priorities." },
    ],
    brief: 'A coffee cup with a small waiting progress ring; then a phone shape with notification bubbles multiplying and crowding the frame.',
  },
  {
    id: 'scene-5',
    duration: 14,
    lines: [
      { t: 0.3, text: 'Instead, choose one small task and finish it before anything else.' },
      { t: 5.0, text: 'That tiny win sets the tone for everything that follows.' },
      { t: 9.1, text: 'Try this for one week and notice how different you feel.' },
      { t: 12.0, text: 'Follow for more simple habits that actually stick.' },
    ],
    brief: 'A single checkbox gets ticked with a satisfying pop, ripples outward; ends on a clean call-to-action card.',
  },
];
