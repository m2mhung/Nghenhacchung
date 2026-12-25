import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Mic, MicOff, Pause, Pencil, Play, Plus, Repeat1, SkipForward, X } from 'lucide-react';
import { useRoom } from '../../context/RoomContext.js';
import { t } from '../../i18n/index.js';
import { AvatarPicker } from '../avatar/AvatarPicker.js';
import { Head } from '../avatar/Head.js';
import { useMyAvatar } from '../avatar/avatarStore.js';
import { ReactionOverlay } from '../comms/ReactionOverlay.js';
import { SeekBar } from '../player/SeekBar.js';
import { alignYouTubeVideo, setYouTubeVideoPlace } from '../player/adapters/YouTubeAdapter.js';
import { formatDurationMmSs, getParticipantRoleLabelVi } from '../player/syncMath.js';
import { useLivingRoomFeed, type CommsFeed, type LivingPerson, type PlayerFeed } from './feed.js';
import { standingRows } from './seating.js';
import { useElementSize, useRoomScene } from './useRoomScene.js';

export interface LivingRoomProps {
  roomSize: number;
  unreadChatCount: number;
  /** The side panel that is open. Phones show one thing at a time: the room steps aside for it. */
  panel: 'player' | 'comms' | null;
  onOpenMusic: () => void;
  onOpenChat: () => void;
  onInvite: () => void;
  /** Cameras and shared screens are drawn here. */
  onVideoHost: (host: HTMLDivElement | null) => void;
}

/** Below this the sofa has four seats and one bubble serves everybody. */
const NARROW_PX = 700;
const MAX_SCENE_PX = 1080;
/** A wall this big has room for bigger people. */
const BIG = { width: 1500, height: 760, scale: 1.3 };
/** Lower than this, the people behind the sofa are only in the list. */
const TOO_LOW_TO_STAND_PX = 380;
const SHIRTS = [
  ['#ffd27a', '#c4a66b'],
  ['#f4a6b0', '#c08c93'],
  ['#9bd0e6', '#7ba6b6'],
  ['#b8d98a', '#94ae75'],
  ['#cfbdf0', '#a498bd'],
  ['#ffb894', '#c7957c'],
  ['#9fdcc4', '#7dad9c'],
] as const;

/** Shirts in order of arrival, so the people on the sofa rarely wear the same colour. */
function useShirts(people: readonly LivingPerson[]) {
  const worn = useRef(new Map<string, number>());
  const here = new Set(people.map((p) => p.id));
  for (const id of worn.current.keys()) if (!here.has(id)) worn.current.delete(id);
  for (const { id } of people) {
    if (worn.current.has(id)) continue;
    const taken = new Set(worn.current.values());
    let next = 0;
    while (taken.has(next)) next += 1;
    worn.current.set(id, next);
  }
  return (id: string) => SHIRTS[(worn.current.get(id) ?? 0) % SHIRTS.length];
}

function describe(person: LivingPerson): string {
  const state = person.isSpeaking
    ? t('đang nói')
    : !person.inVoice
      ? t('chưa vào Voice')
      : person.isMuted
        ? t('đang tắt mic')
        : t('đang bật mic');
  return `${person.name}, ${state}. ${t('Bấm để chỉnh tiếng riêng.')}`;
}

function PersonButton({ person, avatar, shirt, picked, standing, onPick, className = '', style }: {
  person: LivingPerson;
  avatar: string | null;
  shirt: string;
  picked: boolean;
  standing?: boolean;
  onPick: () => void;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <button
      type="button"
      data-testid={`living-person-${person.id}`}
      data-place={standing ? 'behind' : 'sofa'}
      data-speaking={person.isSpeaking}
      aria-pressed={person.isSelf ? undefined : picked}
      aria-label={person.isSelf ? t('Bạn. Bấm để đổi hình của bạn.') : describe(person)}
      onClick={onPick}
      className={`nnc-lr-person ${className}`}
      style={{ ...style, '--shirt': shirt } as React.CSSProperties}
    >
      <span className="nnc-lr-headbox">
        <Head userId={person.userId} avatar={avatar} talking={person.isSpeaking} ring={picked ? '#f1f7f2' : undefined} />
        {person.isSelf && <Pencil aria-hidden="true" className="nnc-lr-badge is-edit" />}
        {!person.isSelf && person.inVoice && person.isMuted && <MicOff aria-hidden="true" className="nnc-lr-badge" />}
      </span>
      <span className="nnc-lr-name"><span>{person.isSelf ? t('Bạn') : person.name}</span></span>
    </button>
  );
}

function Screen({ player, onOpenMusic }: { player: PlayerFeed | null; onOpenMusic: () => void }) {
  const place = useRef<HTMLDivElement>(null);
  const hasVideo = Boolean(player?.hasVideo);
  useLayoutEffect(() => {
    if (!hasVideo) return;
    setYouTubeVideoPlace(place.current);
    return () => setYouTubeVideoPlace(null);
  }, [hasVideo]);
  // People coming and going move the TV without resizing the page.
  useLayoutEffect(() => {
    if (hasVideo) alignYouTubeVideo();
  });

  if (hasVideo) {
    return (
      <div className="nnc-lr-wall is-video">
        <div data-testid="living-tv" data-video="true" className="nnc-lr-tv"><div ref={place} className="nnc-lr-picture" /></div>
      </div>
    );
  }
  const track = player?.track;
  const left = player && player.durationSec > 0 ? formatDurationMmSs(Math.max(0, player.durationSec - player.positionSec)) : null;
  return (
    <div className="nnc-lr-wall">
      <div data-testid="living-tv" data-video="false" className="nnc-lr-tv">
        {track ? (
          <>
            <h2 data-testid="living-title">{track.title}</h2>
            <p>
              {player.isPreparing
                ? t('Đang tải bài…')
                : left
                  ? t('{name} chọn bài này, còn {left}', { name: track.addedBy, left })
                  : t('{name} chọn bài này', { name: track.addedBy })}
            </p>
          </>
        ) : (
          <>
            <h2>{t('Chưa có bài nào đang phát')}</h2>
            <button type="button" data-testid="living-first-song" onClick={onOpenMusic}>{t('Chọn bài đầu tiên')}</button>
          </>
        )}
      </div>
    </div>
  );
}

function PeopleList({ people, avatarOf, shirtOf, onPick, onClose }: {
  people: readonly LivingPerson[];
  avatarOf: (person: LivingPerson) => string | null;
  shirtOf: (id: string) => readonly [string, string];
  onPick: (person: LivingPerson) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // On a phone the keyboard would hide the names.
    if (window.matchMedia?.('(pointer: fine)').matches) input.current?.focus();
  }, []);
  const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase();
  const found = people.filter((p) => plain(p.name).includes(plain(query.trim())));
  return (
    <div
      role="dialog"
      aria-label={t('Mọi người trong phòng')}
      data-testid="living-people-list"
      className="nnc-lr-list"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <div className="nnc-lr-find">
        <input
          ref={input}
          type="text"
          aria-label={t('Tìm tên')}
          placeholder={t('Tìm tên')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button type="button" aria-label={t('Đóng danh sách')} onClick={onClose}><X aria-hidden="true" /></button>
      </div>
      <ul>
        {found.map((person) => (
          <li key={person.id}>
            <button type="button" onClick={() => onPick(person)} style={{ background: shirtOf(person.id)[0] }}>
              <Head userId={person.userId} avatar={avatarOf(person)} talking={person.isSpeaking} />
              <span className="nnc-lr-listname">
                {person.isSelf ? t('Bạn') : person.name}
                {person.role !== 'member' && <small>{t(getParticipantRoleLabelVi(person.role))}</small>}
              </span>
              {person.inVoice && (person.isMuted
                ? <MicOff aria-label={t('đang tắt mic')} />
                : <Mic aria-label={t('đang bật mic')} />)}
            </button>
          </li>
        ))}
      </ul>
      {found.length === 0 && <p>{t('Không có ai tên như vậy.')}</p>}
    </div>
  );
}

function Notices({ player, comms }: { player: PlayerFeed | null; comms: CommsFeed | null }) {
  const news = player?.notice;
  return (
    <>
      {player?.needsTap && player.isPlaying && (
        <div role="alert" className="nnc-lr-note is-loud">
          <p>{t('Trình duyệt đang chờ bạn bấm để mở tiếng nhạc.')}</p>
          <button type="button" data-testid="living-unlock" onClick={player.unlock}>{t('Mở tiếng nhạc')}</button>
        </div>
      )}
      {player?.error && (
        <div role="alert" className="nnc-lr-note is-loud">
          <p>{t(player.error)}</p>
          <button type="button" onClick={player.retry}>{t('Thử tải lại')}</button>
          {player.canControl && player.queueLength > 0 && (
            <button type="button" onClick={player.next}>{t('Qua bài tiếp')}</button>
          )}
        </div>
      )}
      {comms?.voiceError && (
        <div role="alert" className="nnc-lr-note is-loud">
          <p>{t(comms.voiceError)}</p>
          <button type="button" onClick={comms.clearVoiceError}>{t('Đã hiểu')}</button>
        </div>
      )}
      {news && (
        // Good news shows on the TV, the buttons or the queue already; only screen readers need the words.
        <p role={news.kind === 'error' ? 'alert' : 'status'} className={news.kind === 'error' ? 'nnc-lr-news' : 'sr-only'}>
          {t(news.text)}
        </p>
      )}
    </>
  );
}

function MicButton({ comms }: { comms: CommsFeed | null }) {
  const live = Boolean(comms?.inVoice && !comms.isMuted);
  const others = comms?.people.filter((p) => !p.isSelf && p.inVoice).length ?? 0;
  const label = comms?.isJoining
    ? t('Đang mở mic…')
    : !comms?.inVoice
      ? t('Bấm để nói')
      : live
        ? t('Mic đang bật')
        : t('Mic đang tắt');
  return (
    <div className="nnc-lr-talk">
      <button
        type="button"
        data-testid="living-mic"
        data-state={!comms?.inVoice ? 'out' : live ? 'live' : 'muted'}
        aria-pressed={live}
        disabled={!comms || comms.isJoining}
        onClick={() => (comms?.inVoice ? comms.toggleMute() : comms?.joinVoice())}
        className="nnc-lr-mic"
      >
        {comms?.inVoice && !live ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}
        <span>{label}</span>
      </button>
      {comms?.inVoice ? (
        comms.isDeafened ? (
          <button type="button" className="nnc-lr-link" onClick={comms.toggleDeafen}>{t('Nghe lại mọi người')}</button>
        ) : (
          <button type="button" data-testid="living-leave-voice" className="nnc-lr-link" onClick={comms.leaveVoice}>{t('Rời Voice')}</button>
        )
      ) : others > 0 ? (
        <p>{t('{count} người đang trong Voice', { count: others })}</p>
      ) : null}
    </div>
  );
}

function Volume({ player, comms, picked, onDone }: {
  player: PlayerFeed | null;
  comms: CommsFeed | null;
  picked: LivingPerson | undefined;
  onDone: () => void;
}) {
  if (!picked || !comms) {
    return (
      <div className="nnc-lr-volume">
        <label>
          <span>{t('Tiếng nhạc')}</span>
          <input
            type="range"
            data-testid="living-volume"
            min={0}
            max={100}
            value={player?.volumePercent ?? 0}
            disabled={!player}
            onChange={(e) => player?.setVolume(Number(e.target.value))}
          />
        </label>
      </div>
    );
  }
  const silent = !picked.inVoice
    ? t('{name} chưa vào Voice nên chưa có tiếng để chỉnh.', { name: picked.name })
    : !comms.inVoice
      ? t('Bấm nút mic để nghe {name}.', { name: picked.name })
      : null;
  return (
    <div className="nnc-lr-volume" data-person={picked.id}>
      {silent ? (
        <p data-testid="living-voice-note">{silent}</p>
      ) : (
        <label>
          <span>{t('Tiếng của {name}', { name: picked.name })}</span>
          <input
            type="range"
            data-testid="living-person-volume"
            min={0}
            max={100}
            value={Math.round((comms.peerVolumes[picked.id] ?? 1) * 100)}
            onChange={(e) => comms.setPeerVolume(picked.id, Number(e.target.value) / 100)}
          />
        </label>
      )}
      <button type="button" className="nnc-lr-link" onClick={onDone}>{t('Về tiếng nhạc')}</button>
    </div>
  );
}

function MessageForm({ comms }: { comms: CommsFeed | null }) {
  const [draft, setDraft] = useState('');
  return (
    <form
      className="nnc-lr-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!draft.trim() || !comms) return;
        comms.send(draft);
        setDraft('');
      }}
    >
      <input
        type="text"
        data-testid="living-message"
        aria-label={t('Tin nhắn')}
        placeholder={t('Nhắn cho cả phòng')}
        maxLength={1000}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <button type="submit" data-testid="living-send">{t('Gửi')}</button>
    </form>
  );
}

/** The room as a living room: friends on the sofa, the song on the TV, what they write above their heads. */
export function LivingRoom({
  roomSize,
  unreadChatCount,
  panel,
  onOpenMusic,
  onOpenChat,
  onInvite,
  onVideoHost,
}: LivingRoomProps): React.ReactElement {
  const { player, comms } = useLivingRoomFeed();
  const { avatars } = useRoom();
  const mine = useMyAvatar()?.value ?? null;
  const { ref: sceneRef, width, height } = useElementSize<HTMLDivElement>();
  const narrow = width > 0 && width < NARROW_PX;
  const front = narrow ? 4 : 5;

  const people = comms?.people ?? [];
  const { sofa, behind, said, latest } = useRoomScene(people, comms?.messages, front);
  const shirtOf = useShirts(people);
  const avatarOf = (person: LivingPerson) => (person.isSelf ? mine : avatars?.get(person.id) ?? null);

  const [pickedId, setPickedId] = useState<string | null>(null);
  const picked = people.find((p) => p.id === pickedId && !p.isSelf);
  const [listOpen, setListOpen] = useState(false);
  const [choosingAvatar, setChoosingAvatar] = useState(false);
  const listButton = useRef<HTMLButtonElement>(null);
  const closeList = () => {
    setListOpen(false);
    listButton.current?.focus();
  };
  const pick = (person: LivingPerson) => {
    if (person.isSelf) setChoosingAvatar(true);
    else setPickedId((id) => (id === person.id ? null : person.id));
  };

  // Closing a panel puts the keyboard back on the button that opened it.
  const opener = { player: useRef<HTMLButtonElement>(null), comms: useRef<HTMLButtonElement>(null) };
  const lastPanel = useRef(panel);
  useEffect(() => {
    const closed = lastPanel.current;
    lastPanel.current = panel;
    if (closed && !panel) opener[closed].current?.focus();
  }, [panel]);

  const hasVideo = Boolean(player?.hasVideo);
  const scale = !hasVideo && width >= BIG.width && height >= BIG.height ? BIG.scale : 1;
  const cell = narrow ? 58 : 82;
  const perRow = Math.max(4, Math.floor(Math.min(MAX_SCENE_PX, ((width || MAX_SCENE_PX) - 32) / scale) / cell));
  // Fewer rows where another one would push the TV off the screen or make a video tiny.
  const maxRows = height > 0 && height < TOO_LOW_TO_STAND_PX ? 0 : hasVideo || (height > 0 && height < 520) ? 1 : 2;
  const { rows, hidden } = standingRows(behind.length, perRow, maxRows);
  let taken = 0;
  const lines = rows.map((count) => behind.slice(taken, (taken += count)));

  const emptySeat = behind.length === 0 && sofa.length < front;
  const seats = sofa.length + (emptySeat ? 1 : 0);
  const seatOf = (person: LivingPerson) => said[person.userId] ?? said[person.id];
  const speakerSeat = latest ? sofa.findIndex((p) => p.userId === latest.userId || p.id === latest.userId) : -1;
  const allLabel = t('Xem cả {count} người', { count: roomSize });

  const controlsOff = !player?.canControl;
  const nothingToPlay = !player || (!player.track && player.queueLength === 0);
  const isTab = player?.track?.sourceType === 'tab-stream';
  const waitsForTap = Boolean(player?.needsTap && player.isPlaying);

  return (
    <section
      data-testid="living-room"
      data-narrow={narrow}
      aria-label={t('Phòng khách')}
      className={`nnc-lr ${panel ? 'is-covered' : ''}`}
    >
      <div ref={sceneRef} className="nnc-lr-scene" data-crowded={behind.length > 0} data-video={hasVideo} style={{ '--scale': scale } as React.CSSProperties}>
        {comms && <ReactionOverlay reactions={comms.reactions} />}
        <div ref={onVideoHost} className="nnc-lr-cameras" />
        <div aria-hidden="true" className="nnc-lr-lamp" />
        <Screen player={player} onOpenMusic={onOpenMusic} />

        {lines.length > 0 && (
          <div className="nnc-lr-standing">
            {lines.map((line, i) => {
              const last = i === lines.length - 1;
              const more = last && hidden > 0;
              return (
                <div
                  key={last ? 'near' : 'far'}
                  className="nnc-lr-row"
                  style={{ gridTemplateColumns: `repeat(${line.length + (more ? 1 : 0)}, minmax(0, ${narrow ? 66 : 86}px))` }}
                >
                  {line.map((person) => (
                    <PersonButton
                      key={person.id}
                      person={person}
                      avatar={avatarOf(person)}
                      shirt={shirtOf(person.id)[person.isSpeaking ? 0 : 1]}
                      picked={picked?.id === person.id}
                      standing
                      onPick={() => pick(person)}
                      className="nnc-lr-stands"
                      style={{ '--body': last ? '190px' : '268px' } as React.CSSProperties}
                    />
                  ))}
                  {more && (
                    <button type="button" data-testid="living-more" className="nnc-lr-more" aria-label={allLabel} onClick={() => setListOpen(true)}>
                      +{hidden}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="nnc-lr-sofa" style={{ maxWidth: `min(100%, ${Math.max(2, seats) * (MAX_SCENE_PX / 5)}px)` }}>
          {narrow && latest && (
            <button type="button" data-testid="living-bubble" className="nnc-lr-bubble is-shared" onClick={onOpenChat}>
              {speakerSeat >= 0 && (
                <span
                  aria-hidden="true"
                  className="nnc-lr-tail"
                  style={{ left: `calc(3% + 94% * ${(speakerSeat + 0.5) / seats})` }}
                />
              )}
              <span className="nnc-lr-said">
                <strong>{sofa[speakerSeat]?.isSelf ? t('Bạn') : latest.name}:</strong> {said[latest.userId].text}
              </span>
            </button>
          )}
          <div aria-hidden="true" className="nnc-lr-back" />
          <div className="nnc-lr-seats" style={{ gridTemplateColumns: `repeat(${seats}, minmax(0, 1fr))` }}>
            {sofa.map((person) => (
              <div key={person.id} className="nnc-lr-seat">
                {!narrow && seatOf(person) && (
                  <button
                    key={seatOf(person).messageId}
                    type="button"
                    data-testid="living-bubble"
                    className="nnc-lr-bubble"
                    aria-label={`${person.isSelf ? t('Bạn') : person.name}: ${seatOf(person).text}. ${t('Mở trò chuyện')}`}
                    onClick={onOpenChat}
                  >
                    <span className="nnc-lr-said">{seatOf(person).text}</span>
                  </button>
                )}
                <PersonButton
                  person={person}
                  avatar={avatarOf(person)}
                  shirt={shirtOf(person.id)[0]}
                  picked={picked?.id === person.id}
                  onPick={() => pick(person)}
                  className="nnc-lr-sits"
                />
              </div>
            ))}
            {emptySeat && (
              <button type="button" data-testid="living-invite" className="nnc-lr-empty" onClick={onInvite}>
                <Plus aria-hidden="true" />
                <span>{t('Rủ thêm bạn')}</span>
              </button>
            )}
          </div>
          <div aria-hidden="true" className="nnc-lr-cushion" />
        </div>
        <p aria-live="polite" className="sr-only">
          {latest && sofa[speakerSeat]?.isSelf !== true ? `${latest.name}: ${said[latest.userId].text}` : ''}
        </p>
        {listOpen && (
          <PeopleList
            people={people}
            avatarOf={avatarOf}
            shirtOf={shirtOf}
            onClose={closeList}
            onPick={(person) => {
              closeList();
              if (person.isSelf) setChoosingAvatar(true);
              else setPickedId(person.id);
            }}
          />
        )}
      </div>

      <div className="nnc-lr-bar">
        <Notices player={player} comms={comms} />
        <div className="nnc-lr-controls">
          <div className="nnc-lr-song">
            <div className="nnc-lr-songtop">
              <p data-testid="living-song">
                {hasVideo && player?.track ? player.track.title : player?.track ? t('Đang phát') : t('Chưa có bài nào')}
              </p>
              {player?.soundOnly && (
                <button type="button" data-testid="living-sound-only" className="nnc-lr-link" onClick={player.soundOnly.toggle}>
                  {player.soundOnly.on ? t('Hiện lại video') : t('Chỉ nghe tiếng')}
                </button>
              )}
            </div>
            <SeekBar
              positionSec={player?.positionSec ?? 0}
              durationSec={player?.durationSec ?? 0}
              maxSec={player?.maxSec ?? 100}
              disabled={!player?.track || isTab || controlsOff}
              onSeek={(sec) => player?.seek(sec)}
            />
          </div>
          <div className="nnc-lr-buttons">
            <button
              type="button"
              data-testid="living-play"
              className="is-wide"
              disabled={!player?.error && !waitsForTap && (nothingToPlay || isTab || controlsOff)}
              onClick={() => (player?.error ? player.retry() : player?.playPause())}
            >
              {player?.isPlaying && !player.error && !waitsForTap
                ? <><Pause aria-hidden="true" /><span>{t('Tạm dừng')}</span></>
                : <><Play aria-hidden="true" /><span>{t('Phát')}</span></>}
            </button>
            <button type="button" data-testid="living-next" aria-label={t('Chuyển bài tiếp theo')} disabled={nothingToPlay || controlsOff} onClick={() => player?.next()}>
              <SkipForward aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="living-repeat"
              aria-label={t('Lặp lại bài đang phát')}
              aria-pressed={player?.repeatOne ?? false}
              disabled={isTab || controlsOff}
              onClick={() => player?.toggleRepeat()}
            >
              <Repeat1 aria-hidden="true" />
            </button>
          </div>
          <MicButton comms={comms} />
          <Volume player={player} comms={comms} picked={picked} onDone={() => setPickedId(null)} />
          <MessageForm comms={comms} />
          <div className="nnc-lr-links">
            <button ref={opener.player} type="button" data-testid="living-open-music" className="nnc-lr-link" onClick={onOpenMusic}>
              {!player?.queueLength
                ? t('Thêm bài')
                : t(narrow ? '{count} bài chờ' : 'Xem {count} bài đang chờ', { count: player.queueLength })}
            </button>
            <button ref={opener.comms} type="button" data-testid="living-open-chat" className="nnc-lr-link" onClick={onOpenChat}>
              {t('Trò chuyện và công cụ')}
              {unreadChatCount > 0 && (
                <span className="nnc-lr-unread" aria-label={t('{count} tin mới', { count: unreadChatCount })}>
                  {unreadChatCount > 99 ? '99+' : unreadChatCount}
                </span>
              )}
            </button>
            {roomSize > front && !(narrow && hidden > 0 && lines.length > 0) && (
              <button ref={listButton} type="button" data-testid="living-everyone" className="nnc-lr-link" aria-expanded={listOpen} onClick={() => setListOpen((open) => !open)}>
                {narrow ? t('Cả {count} người', { count: roomSize }) : allLabel}
              </button>
            )}
          </div>
        </div>
      </div>

      {choosingAvatar && (
        <AvatarPicker
          userId={people.find((p) => p.isSelf)?.userId ?? 'me'}
          onClose={() => setChoosingAvatar(false)}
        />
      )}
    </section>
  );
}
