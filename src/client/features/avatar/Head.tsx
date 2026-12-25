import React from 'react';
import { avatarIconId, type AvatarIconId } from '../../../shared/avatar.js';

/** Everything is drawn on 120 × 120, with the face as a circle around (60, 62). */
const INK = '#17302f';
const TALKING_RING = '#ffd27a';

const SHORT = 'M20 60C16 10 104 10 100 60z';
const LONG = 'M16 112C6 40 22 8 60 8s54 32 44 104z';
const BOB = 'M14 88C8 30 30 8 60 8s52 22 46 80z';
/** [hair behind the face, hair over the forehead] */
const HAIRCUTS: readonly [string, string][] = [
  [SHORT, 'M24 52C28 22 92 22 96 52C76 40 52 40 24 52z'],
  [LONG, 'M24 56C28 22 92 22 96 56C84 46 74 38 66 30C56 42 40 50 24 56z'],
  [SHORT, 'M24 50C30 18 90 18 96 50C80 36 66 46 54 38C44 44 34 46 24 50z'],
  [BOB, 'M23 56C26 20 94 20 97 56C80 50 40 50 23 56z'],
];
const SKINS = ['#e8b48c', '#f0c6a4', '#d9a47c', '#f2cfb0', '#c98f68'];
const HAIRS = ['#2a1c17', '#4a2a1e', '#17191c', '#7a3324', '#5b4636', '#33272e', '#8a5a34'];

/** The same person gets the same face on every device. */
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

const DOT_EYES = (
  <>
    <circle cx="47" cy="66" r="3.6" fill={INK} />
    <circle cx="73" cy="66" r="3.6" fill={INK} />
  </>
);

function Mouth({ talking, down = 0 }: { talking: boolean; down?: number }) {
  return (
    <path
      transform={down ? `translate(0 ${down})` : undefined}
      d={talking ? 'M52 78h16a8 8 0 0 1-16 0z' : 'M51 79c5 5 13 5 18 0'}
      fill={talking ? INK : 'none'}
      stroke={INK}
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}

function Beak({ talking }: { talking: boolean }) {
  return talking ? (
    <path d="M50 73h20L60 80zM53 84h14l-7 7z" fill="#ef9a2f" stroke="#c97416" strokeWidth="2" strokeLinejoin="round" />
  ) : (
    <path d="M50 75h20L60 85z" fill="#ef9a2f" stroke="#c97416" strokeWidth="2" strokeLinejoin="round" />
  );
}

const pair = (draw: (side: 'left' | 'right') => React.ReactNode) => (
  <>
    {draw('left')}
    <g transform="translate(120 0) scale(-1 1)">{draw('right')}</g>
  </>
);

interface Animal {
  skin: string;
  behind?: React.ReactNode;
  over?: React.ReactNode;
  eyes?: React.ReactNode;
  mouth: (talking: boolean) => React.ReactNode;
}

const nose = (y: number, fill = '#c2564b') => <path d={`M55 ${y}h10l-5 6z`} fill={fill} stroke={fill} strokeWidth="2" strokeLinejoin="round" />;

const ANIMALS: Record<AvatarIconId, Animal> = {
  cat: {
    skin: '#f2a65a',
    behind: pair(() => (
      <>
        <path d="M26 50 28 14 58 32z" fill="#f2a65a" stroke="#f2a65a" strokeWidth="6" strokeLinejoin="round" />
        <path d="M34 38 35 24 47 32z" fill="#ffd9b8" />
      </>
    )),
    over: (
      <>
        <path d="M60 29v10M50 31l2 8M70 31l-2 8" stroke="#c97a30" strokeWidth="4" strokeLinecap="round" />
        <path d="M34 75l-15-3M34 81l-15 3M86 75l15-3M86 81l15 3" stroke={INK} strokeWidth="2.4" strokeLinecap="round" />
        {nose(72)}
      </>
    ),
    mouth: (talking) => <Mouth talking={talking} down={4} />,
  },
  dog: {
    skin: '#f1dcc0',
    over: (
      <>
        <ellipse cx="74" cy="64" rx="12" ry="14" fill="#c99a6b" />
        {pair(() => <path d="M34 34C14 32 8 70 22 84c12-4 18-26 12-50z" fill="#8a5a34" />)}
        <ellipse cx="60" cy="74" rx="6.5" ry="4.5" fill={INK} />
      </>
    ),
    mouth: (talking) => <Mouth talking={talking} down={5} />,
  },
  bear: {
    skin: '#a06a43',
    behind: pair(() => (
      <>
        <circle cx="31" cy="32" r="15" fill="#a06a43" />
        <circle cx="31" cy="32" r="8" fill="#d9a77f" />
      </>
    )),
    over: (
      <>
        <ellipse cx="60" cy="79" rx="18" ry="14" fill="#ecd0b0" />
        <ellipse cx="60" cy="72" rx="6" ry="4.2" fill={INK} />
      </>
    ),
    mouth: (talking) => <Mouth talking={talking} down={4} />,
  },
  rabbit: {
    skin: '#f5eef0',
    behind: pair(() => (
      <g transform="rotate(-8 42 40)">
        <ellipse cx="42" cy="20" rx="11" ry="27" fill="#f5eef0" />
        <ellipse cx="42" cy="22" rx="5.5" ry="19" fill="#f4b9c2" />
      </g>
    )),
    over: (
      <>
        {pair(() => <circle cx="37" cy="77" r="6" fill="#f4b9c2" />)}
        {nose(72, '#e5808f')}
      </>
    ),
    mouth: (talking) => <Mouth talking={talking} down={4} />,
  },
  fox: {
    skin: '#e8743b',
    behind: pair(() => (
      <>
        <path d="M24 54 26 12 58 34z" fill="#e8743b" stroke="#e8743b" strokeWidth="6" strokeLinejoin="round" />
        <path d="M25 29 26 13 38 21z" fill="#3b2a24" stroke="#3b2a24" strokeWidth="5" strokeLinejoin="round" />
      </>
    )),
    over: (
      <>
        <path d="M22.2 66C36 66 53 68 60 79 67 68 84 66 97.8 66A38 38 0 0 1 22.2 66z" fill="#fff3e6" />
        <ellipse cx="60" cy="78" rx="6" ry="4.4" fill={INK} />
      </>
    ),
    eyes: (
      <>
        <circle cx="46" cy="60" r="3.8" fill={INK} />
        <circle cx="74" cy="60" r="3.8" fill={INK} />
      </>
    ),
    mouth: (talking) => <Mouth talking={talking} down={9} />,
  },
  panda: {
    skin: '#fbfaf5',
    behind: pair(() => <circle cx="30" cy="32" r="15" fill="#2b2f33" />),
    over: (
      <>
        {pair(() => <ellipse cx="45" cy="65" rx="10" ry="12.5" transform="rotate(24 45 65)" fill="#2b2f33" />)}
        <ellipse cx="60" cy="75" rx="5.5" ry="3.8" fill="#2b2f33" />
      </>
    ),
    eyes: (
      <>
        <circle cx="47" cy="64" r="3.8" fill="#ffffff" />
        <circle cx="73" cy="64" r="3.8" fill="#ffffff" />
      </>
    ),
    mouth: (talking) => <Mouth talking={talking} down={5} />,
  },
  frog: {
    skin: '#7cc46a',
    behind: pair(() => <circle cx="40" cy="30" r="16" fill="#7cc46a" />),
    over: pair(() => <circle cx="35" cy="74" r="6" fill="#f0a59a" />),
    eyes: pair(() => (
      <>
        <circle cx="40" cy="29" r="10" fill="#ffffff" />
        <circle cx="42" cy="30" r="5" fill={INK} />
      </>
    )),
    mouth: (talking) => (
      <path
        d={talking ? 'M42 70h36a18 16 0 0 1-36 0z' : 'M42 72c9 10 27 10 36 0'}
        fill={talking ? INK : 'none'}
        stroke={INK}
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ),
  },
  penguin: {
    skin: '#34435f',
    over: (
      <>
        {pair(() => <ellipse cx="46" cy="66" rx="16" ry="18" fill="#f8f6ef" />)}
        <ellipse cx="60" cy="81" rx="21" ry="15" fill="#f8f6ef" />
      </>
    ),
    mouth: (talking) => <Beak talking={talking} />,
  },
  pig: {
    skin: '#f7b8c3',
    behind: pair(() => <path d="M26 46 28 16 56 30z" fill="#ec95a5" stroke="#ec95a5" strokeWidth="6" strokeLinejoin="round" />),
    over: (
      <>
        <ellipse cx="60" cy="75" rx="14" ry="9.5" fill="#ec95a5" />
        <ellipse cx="55" cy="75" rx="2.2" ry="3.4" fill="#8c3f50" />
        <ellipse cx="65" cy="75" rx="2.2" ry="3.4" fill="#8c3f50" />
      </>
    ),
    eyes: (
      <>
        <circle cx="44" cy="60" r="3.6" fill={INK} />
        <circle cx="76" cy="60" r="3.6" fill={INK} />
      </>
    ),
    mouth: (talking) => <Mouth talking={talking} down={10} />,
  },
  chick: {
    skin: '#ffd85e',
    behind: <path d="M58 30c-12-8-10-22 0-26 0 8 12 10 6 26z" fill="#f3b93a" stroke="#f3b93a" strokeWidth="4" strokeLinejoin="round" />,
    over: pair(() => <circle cx="35" cy="76" r="6" fill="#f7a96b" />),
    mouth: (talking) => <Beak talking={talking} />,
  },
  koala: {
    skin: '#a9b5bd',
    behind: pair(() => (
      <>
        <circle cx="25" cy="46" r="19" fill="#94a2ac" />
        <circle cx="26" cy="47" r="11" fill="#ecc9d0" />
      </>
    )),
    over: <ellipse cx="60" cy="71" rx="8" ry="11" fill="#3b4147" />,
    eyes: (
      <>
        <circle cx="43" cy="62" r="3.8" fill={INK} />
        <circle cx="77" cy="62" r="3.8" fill={INK} />
      </>
    ),
    mouth: (talking) => <Mouth talking={talking} down={10} />,
  },
  lion: {
    skin: '#f6c667',
    behind: (
      <>
        {Array.from({ length: 12 }, (_, i) => (
          <circle key={i} cx="60" cy="18" r="14" transform={`rotate(${i * 30} 60 62)`} fill="#b9652a" />
        ))}
        <circle cx="60" cy="62" r="46" fill="#b9652a" />
      </>
    ),
    over: (
      <>
        <ellipse cx="60" cy="80" rx="17" ry="12" fill="#fce6bb" />
        {nose(71, '#8a4a22')}
      </>
    ),
    mouth: (talking) => <Mouth talking={talking} down={4} />,
  },
};

export interface HeadProps {
  /** Decides the drawn face of somebody who chose no picture. */
  userId: string;
  avatar?: string | null;
  talking?: boolean;
  /** Ring around the head when nobody is talking. */
  ring?: string;
  className?: string;
}

/** A person's head: their photo, the animal they chose, or a drawn face. Purely decorative. */
export function Head({ userId, avatar, talking = false, ring, className = '' }: HeadProps): React.ReactElement {
  const iconId = avatarIconId(avatar);
  if (avatar && !iconId) {
    return (
      <span aria-hidden="true" data-avatar="photo" className={`nnc-head ${className}`}>
        <img src={avatar} alt="" draggable={false} style={{ outlineColor: talking ? TALKING_RING : ring ?? '#f1f7f2' }} />
      </span>
    );
  }
  const seed = hash(userId);
  const [back, fringe] = HAIRCUTS[seed % HAIRCUTS.length];
  const hair = HAIRS[(seed >>> 4) % HAIRS.length];
  const animal = iconId ? ANIMALS[iconId] : null;
  const skin = animal?.skin ?? SKINS[(seed >>> 8) % SKINS.length];
  return (
    <span aria-hidden="true" data-avatar={iconId ?? 'face'} className={`nnc-head ${className}`}>
      <svg viewBox="0 0 120 120" focusable="false">
        {animal ? animal.behind : <path d={back} fill={hair} />}
        <circle cx="60" cy="62" r="38" fill={skin} stroke={talking ? TALKING_RING : ring ?? skin} strokeWidth="6" />
        {animal ? animal.over : <path d={fringe} fill={hair} />}
        {animal?.eyes ?? DOT_EYES}
        {animal ? animal.mouth(talking) : <Mouth talking={talking} />}
      </svg>
    </span>
  );
}
