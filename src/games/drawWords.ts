export type DrawDifficulty = 'easy' | 'medium' | 'hard';

export interface DrawWordEntry {
  id: string;
  word: string;
  difficulty: DrawDifficulty;
  category: string;
  points: 100 | 150 | 200;
}

export interface NormalizedStroke {
  id: string;
  peerId: string;
  kind: 'stroke';
  color: string;
  width: number; // Normalized relative to min(canvasW, canvasH), e.g. 0.008..0.045
  eraser: boolean;
  points: Array<[number, number]>; // Each [x, y] normalized to [0..1]
}

export interface NormalizedFill {
  id: string;
  peerId: string;
  kind: 'fill';
  color: string;
  x: number;
  y: number;
}

export type DrawOp = NormalizedStroke | NormalizedFill;

export const DRAW_COLORS: ReadonlyArray<string> = [
  '#EEF2F6', // Crisp White
  '#38BDF8', // Optical Ice Cyan
  '#00F0A0', // Signal Mint
  '#5EEAD4', // Arctic teal
  '#818CF8', // Indigo
  '#0E7490', // Deep cyan
  '#60A5FA', // Cobalt Blue
  '#A3E635', // Lime
  '#94A3B8', // Cool Slate
  '#06080B', // Obsidian Black
];

function makeList(
  difficulty: DrawDifficulty,
  prefix: string,
  groups: ReadonlyArray<[string, readonly string[]]>
): DrawWordEntry[] {
  const points = difficulty === 'easy' ? 100 : difficulty === 'medium' ? 150 : 200;
  const out: DrawWordEntry[] = [];
  let n = 1;
  for (const [category, words] of groups) {
    for (const word of words) {
      out.push({
        id: `${prefix}-${String(n++).padStart(3, '0')}`,
        word,
        difficulty,
        category,
        points,
      });
    }
  }
  return out;
}

const EASY_GROUPS: ReadonlyArray<[string, readonly string[]]> = [
  ['Objects', ['Sun', 'Moon', 'Star', 'Cloud', 'Heart', 'House', 'Tree', 'Flower', 'Apple', 'Chair', 'Table', 'Cup', 'Book', 'Key', 'Clock', 'Phone', 'Hat', 'Shoe', 'Umbrella', 'Balloon', 'Pencil', 'Scissors', 'Spoon', 'Fork', 'Ladder', 'Bridge', 'Candle', 'Ring']],
  ['Animals', ['Cat', 'Dog', 'Fish', 'Bird', 'Duck', 'Frog', 'Snake', 'Bear', 'Pig', 'Cow', 'Bee', 'Ant', 'Whale', 'Shark', 'Crab', 'Lion', 'Owl', 'Bat', 'Mouse', 'Rabbit']],
  ['Food & Desi', ['Pizza', 'Burger', 'Samosa', 'Chai Cup', 'Ice Cream', 'Donut', 'Banana', 'Mango', 'Cake', 'Egg', 'Bread', 'Cookie', 'Lollipop', 'Grapes', 'Carrot', 'Watermelon', 'Fries', 'Taco']],
  ['Actions', ['Smile', 'Cry', 'Sleep', 'Wave', 'Run', 'Jump', 'Swim', 'Sing', 'Dance', 'Read', 'Clap', 'Kick', 'Fly', 'Climb']],
  ['Gaming & Pop', ['Sword', 'Shield', 'Crown', 'Ghost', 'Robot', 'Bomb', 'Pokeball', 'Dice', 'Joystick', 'Diamond', 'Rocket', 'Alien']],
  ['Places', ['Beach', 'Island', 'Mountain', 'River', 'Cave', 'Road', 'Tent', 'Castle', 'Park', 'Bridge Hut', 'Pool', 'Camp']],
];

const MEDIUM_GROUPS: ReadonlyArray<[string, readonly string[]]> = [
  ['Objects', ['Bicycle', 'Skateboard', 'Telescope', 'Microscope', 'Headphones', 'Laptop', 'Camera', 'Guitar', 'Drum Set', 'Violin', 'Sunglasses', 'Backpack', 'Compass', 'Hourglass', 'Anchor', 'Parachute', 'Traffic Light', 'Windmill', 'Scissors Box', 'Lantern', 'Microphone', 'Keyboard', 'Toothbrush', 'Megaphone', 'Flashlight', 'Padlock']],
  ['Animals', ['Elephant', 'Giraffe', 'Penguin', 'Octopus', 'Dolphin', 'Kangaroo', 'Turtle', 'Peacock', 'Butterfly', 'Scorpion', 'Flamingo', 'Hedgehog', 'Squirrel', 'Jellyfish', 'Seahorse', 'Crocodile', 'Camel', 'Gorilla']],
  ['Food & Desi', ['Pani Puri', 'Masala Dosa', 'Biryani Pot', 'Momos', 'Jalebi', 'Gulab Jamun', 'Noodles', 'Sushi', 'Popcorn', 'Pancake', 'Cupcake', 'Sandwich', 'Coconut', 'Pineapple', 'Chili Pepper', 'Milkshake', 'Teapot', 'Lassi Glass']],
  ['Actions', ['Selfie', 'Juggling', 'Fishing', 'Surfing', 'Cycling', 'Baking', 'Gardening', 'Skating', 'Boxing', 'Yawning', 'Sneezing', 'Bowling', 'Archery', 'Painting']],
  ['Gaming & Pop', ['Astronaut', 'Ninja', 'Pirate', 'Vampire', 'Dragon', 'Mermaid', 'Wizard', 'Creeper', 'Treasure', 'Spaceship', 'Meteor', 'Trophy', 'Gamepad', 'VR Headset']],
  ['Places', ['Lighthouse', 'Igloo', 'Pyramid', 'Volcano', 'Waterfall', 'Airport', 'Submarine', 'Ferris Wheel', 'Treehouse', 'Metro Train', 'Stadium', 'Bridge Arch', 'Observatory', 'Skyscraper']],
];

const HARD_GROUPS: ReadonlyArray<[string, readonly string[]]> = [
  ['Objects', ['Espresso Machine', 'Sewing Machine', 'Record Player', 'Typewriter', 'Sandcastle', 'Hot Air Balloon', 'Saxophone', 'Electric Guitar', 'Chandelier', 'Drone Camera', 'Swiss Army Knife', 'Snow Globe', 'Alarm Bell', 'Stethoscope', 'Solar Panel', 'Satellite Dish', 'Mechanical Watch', 'Grand Piano', 'Steam Iron', 'Bowling Pins', 'Bunk Bed', 'Ferris Pod', 'Origami Crane', 'Kaleidoscope']],
  ['Animals', ['Chameleon', 'Platypus', 'Praying Mantis', 'Peacock Dance', 'Hammerhead Shark', 'Porcupine', 'Rhino Charge', 'Narwhal', 'Bald Eagle', 'Polar Bear', 'Hippopotamus', 'Koala Branch', 'Ostrich Run', 'Dragonfly', 'Armadillo', 'Vulture', 'Walrus', 'Pelican']],
  ['Food & Desi', ['Vada Pav', 'Tandoori Grill', 'Chole Bhature', 'Kulfi Cart', 'Filter Coffee', 'Croissant', 'Spaghetti Fork', 'Ramen Bowl', 'Banana Split', 'Cheese Fondue', 'Barbecue', 'Birthday Pie', 'Pomegranate', 'Pretzel Knot', 'Waffle Stack', 'Dim Sum']],
  ['Actions', ['Moonwalking', 'Tightrope Walk', 'Rock Climbing', 'Weightlifting', 'Photobombing', 'High Five', 'Karate Chop', 'Scuba Diving', 'Paragliding', 'Snowboarding', 'Sleepwalking', 'Meditation', 'Tug of War', 'Magic Trick', 'Horse Riding', 'Conductor']],
  ['Gaming & Pop', ['Time Machine', 'Portal Gun', 'Jetpack', 'Lightsaber', 'Hoverboard', 'Mech Robot', 'Zombie Horde', 'Haunted Mirror', 'Crystal Ball', 'Boss Battle', 'Final Lap', 'Speedrun', 'Black Hole', 'Supernova', 'Cyberpunk City', 'Secret Passage']],
  ['Places', ['Roller Coaster', 'Space Station', 'Taj Mahal', 'Eiffel Tower', 'Coral Reef', 'Canyon Bridge', 'Train Junction', 'Night Market', 'Suspension Bridge', 'Haunted Mansion', 'Wind Turbine', 'Desert Oasis', 'Ski Resort', 'Rooftop Cafe', 'Bus Depot', 'Harbor Dock']],
];

export const DRAW_WORDS: ReadonlyArray<DrawWordEntry> = [
  ...makeList('easy', 'de', EASY_GROUPS),
  ...makeList('medium', 'dm', MEDIUM_GROUPS),
  ...makeList('hard', 'dh', HARD_GROUPS),
];

export function clampNorm(val: unknown): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, Number(n.toFixed(4))));
}

export function validateDrawOp(raw: Record<string, unknown>, senderPeerId: string): DrawOp | null {
  const color = typeof raw.color === 'string' && DRAW_COLORS.includes(raw.color.toUpperCase()) ? raw.color.toUpperCase() : '#38BDF8';
  const id = typeof raw.id === 'string' && raw.id.length > 0 ? raw.id.slice(0, 48) : crypto.randomUUID().slice(0, 12);

  if (raw.kind === 'fill') {
    return {
      id,
      peerId: senderPeerId,
      kind: 'fill',
      color,
      x: clampNorm(raw.x),
      y: clampNorm(raw.y),
    };
  }

  if (raw.kind === 'stroke' && Array.isArray(raw.points) && raw.points.length >= 1) {
    const widthRaw = typeof raw.width === 'number' ? raw.width : 0.012;
    const width = Math.max(0.003, Math.min(0.06, Number(widthRaw.toFixed(4))));
    const pts: Array<[number, number]> = [];
    for (const p of raw.points.slice(0, 96)) {
      if (Array.isArray(p) && p.length >= 2) {
        pts.push([clampNorm(p[0]), clampNorm(p[1])]);
      }
    }
    if (pts.length === 0) return null;
    return {
      id,
      peerId: senderPeerId,
      kind: 'stroke',
      color,
      width,
      eraser: raw.eraser === true,
      points: pts,
    };
  }
  return null;
}

/**
 * Progressive hint mask: reveals 0 letters early, 1 letter at >=45% elapsed, 2 letters at >=75%.
 * Preserves spaces between words cleanly.
 */
export function buildProgressiveMask(word: string, elapsedRatio: number): string {
  const chars = [...word];
  const letterIndexes: number[] = [];
  chars.forEach((ch, idx) => {
    if (/[A-Za-zÄÖÜäöüß0-9]/.test(ch)) letterIndexes.push(idx);
  });

  const revealCount =
    elapsedRatio >= 0.75 && letterIndexes.length >= 5
      ? 2
      : elapsedRatio >= 0.45 && letterIndexes.length >= 3
        ? 1
        : 0;

  const revealed = new Set<number>();
  if (revealCount >= 1) revealed.add(letterIndexes[0]);
  if (revealCount >= 2) revealed.add(letterIndexes[Math.floor(letterIndexes.length * 0.6)]);

  return chars
    .map((ch, idx) => {
      if (ch === ' ') return '  ';
      if (!/[A-Za-zÄÖÜäöüß0-9]/.test(ch)) return ch;
      return revealed.has(idx) ? ch.toUpperCase() : '_';
    })
    .join(' ')
    .replace(/\s{4,}/g, '   ')
    .trim();
}

export function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  let curr = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}
