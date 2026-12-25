import React from 'react';
import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomContext, type RoomContextValue } from '../../../src/client/context/RoomContext';
import { LivingRoom, type LivingRoomProps } from '../../../src/client/features/living-room/LivingRoom';
import { publish, type CommsFeed, type LivingPerson, type PlayerFeed } from '../../../src/client/features/living-room/feed';
import { resetMyAvatarForTests } from '../../../src/client/features/avatar/avatarStore';
import type { ChatMessage, TrackItem } from '../../../src/shared/types';

const person = (id: string, name: string, more: Partial<LivingPerson> = {}): LivingPerson => ({
  id, userId: `u-${id}`, name, isSelf: false, role: 'member', inVoice: false, isMuted: false, isSpeaking: false, ...more,
});
const me = person('me', 'Hùng', { isSelf: true, role: 'host' });
const crowd = (n: number) => [me, ...Array.from({ length: n - 1 }, (_, i) => person(`p${i}`, `Bạn số ${i}`))];
const said = (id: string, from: LivingPerson, text: string): ChatMessage => ({
  id, roomId: 'r', senderId: from.userId, senderName: from.name, text, createdAt: 1, kind: 'user',
});
const song: TrackItem = { id: 't', url: '/a.mp3', title: 'Đêm Mưa', sourceType: 'audio', addedBy: 'Mai', addedAt: 1 };

const player = (more: Partial<PlayerFeed> = {}): PlayerFeed => ({
  track: song, queueLength: 0, isPlaying: true, hasVideo: false, isPreparing: false, positionSec: 10, durationSec: 70, maxSec: 70,
  volumePercent: 85, repeatOne: false, canControl: true, needsTap: false, error: null, notice: null, soundOnly: null,
  playPause: vi.fn(), next: vi.fn(), toggleRepeat: vi.fn(), seek: vi.fn(), setVolume: vi.fn(), unlock: vi.fn(), retry: vi.fn(), ...more,
});
const comms = (more: Partial<CommsFeed> = {}): CommsFeed => ({
  people: [me], messages: [], reactions: [], inVoice: false, isJoining: false, isMuted: false, isDeafened: false, voiceError: null,
  peerVolumes: {}, joinVoice: vi.fn(), leaveVoice: vi.fn(), toggleMute: vi.fn(), toggleDeafen: vi.fn(), clearVoiceError: vi.fn(),
  setPeerVolume: vi.fn(), send: vi.fn(), ...more,
});

let props: LivingRoomProps;
function show(p: PlayerFeed | null, c: CommsFeed, avatars = new Map<string, string>()) {
  publish('player', p);
  publish('comms', c);
  const ui = () => (
    <RoomContext.Provider value={{ avatars, room: null, socket: null } as unknown as RoomContextValue}>
      <LivingRoom {...props} roomSize={c.people.length} />
    </RoomContext.Provider>
  );
  return render(ui());
}
const tell = (c: CommsFeed) => act(() => publish('comms', c));

beforeEach(() => {
  localStorage.clear();
  resetMyAvatarForTests();
  props = {
    roomSize: 1, unreadChatCount: 0, panel: null, onOpenMusic: vi.fn(), onOpenChat: vi.fn(), onInvite: vi.fn(), onVideoHost: vi.fn(),
  };
});
afterEach(() => {
  act(() => {
    publish('player', null);
    publish('comms', null);
  });
  vi.useRealTimers();
});

describe('living room', () => {
  it('shows the song, who picked it and the time left', () => {
    show(player(), comms());
    expect(screen.getByTestId('living-title')).toHaveTextContent('Đêm Mưa');
    expect(screen.getByText('Mai chọn bài này, còn 01:00')).toBeInTheDocument();
  });

  it('leads a person who is alone to the first song and to inviting friends', () => {
    show(player({ track: null }), comms());
    fireEvent.click(screen.getByTestId('living-first-song'));
    expect(props.onOpenMusic).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('living-invite'));
    expect(props.onInvite).toHaveBeenCalled();
    expect(screen.getByTestId('living-play')).toBeDisabled();
  });

  it('seats five people, lets the others stand behind and counts everybody', () => {
    const { container } = show(player(), comms({ people: crowd(40) }));
    expect(container.querySelectorAll('[data-place="sofa"]')).toHaveLength(5);
    const standing = container.querySelectorAll('[data-place="behind"]').length;
    const more = Number(screen.getByTestId('living-more').textContent!.slice(1));
    expect(5 + standing + more).toBe(40);
    expect(screen.queryByTestId('living-invite')).toBeNull();
  });

  it('brings somebody who starts to talk to the sofa, in place of a quiet person', () => {
    const people = crowd(12);
    show(player(), comms({ people }));
    const place = () => screen.getByTestId('living-person-p9').getAttribute('data-place');
    expect(place()).toBe('behind');
    tell(comms({ people: people.map((p) => (p.id === 'p9' ? { ...p, inVoice: true, isSpeaking: true } : p)) }));
    expect(place()).toBe('sofa');
    expect(screen.getByTestId('living-person-me')).toHaveAttribute('data-place', 'sofa');
    tell(comms({ people }));
    expect(place()).toBe('sofa');
  });

  it('finds a person by name without Vietnamese accents', () => {
    show(player(), comms({ people: [...crowd(8), person('d', 'Đức Phương')] }));
    fireEvent.click(screen.getByTestId('living-everyone'));
    const list = within(screen.getByTestId('living-people-list'));
    fireEvent.change(list.getByRole('textbox'), { target: { value: 'duc phuong' } });
    expect(list.getAllByRole('listitem')).toHaveLength(1);
    fireEvent.change(list.getByRole('textbox'), { target: { value: 'zzz' } });
    expect(list.getByText('Không có ai tên như vậy.')).toBeInTheDocument();
    fireEvent.keyDown(list.getByRole('textbox'), { key: 'Escape' });
    expect(screen.queryByTestId('living-people-list')).toBeNull();
    expect(screen.getByTestId('living-everyone')).toHaveFocus();
  });

  it('sets the voice of one person, and says why when there is nothing to set', () => {
    const mai = person('mai', 'Mai', { inVoice: true });
    const lan = person('lan', 'Lan');
    const c = comms({ people: [me, mai, lan], inVoice: true, peerVolumes: { mai: 0.4 } });
    show(player(), c);
    expect(screen.getByTestId('living-volume')).toHaveValue('85');
    fireEvent.click(screen.getByTestId('living-person-mai'));
    const slider = screen.getByRole('slider', { name: 'Tiếng của Mai' });
    expect(slider).toHaveValue('40');
    fireEvent.change(slider, { target: { value: '25' } });
    expect(c.setPeerVolume).toHaveBeenCalledWith('mai', 0.25);
    fireEvent.click(screen.getByTestId('living-person-lan'));
    expect(screen.getByTestId('living-voice-note')).toHaveTextContent('Lan chưa vào Voice');
    fireEvent.click(screen.getByTestId('living-person-lan'));
    expect(screen.getByTestId('living-volume')).toBeInTheDocument();
  });

  it('turns to the music again when the chosen person leaves', () => {
    const mai = person('mai', 'Mai', { inVoice: true });
    show(player(), comms({ people: [me, mai], inVoice: true }));
    fireEvent.click(screen.getByTestId('living-person-mai'));
    expect(screen.getByTestId('living-person-volume')).toBeInTheDocument();
    tell(comms({ inVoice: true }));
    expect(screen.getByTestId('living-volume')).toBeInTheDocument();
  });

  it('has one microphone button that joins first and then turns the sound on and off', () => {
    const c = comms();
    show(player(), c);
    const mic = screen.getByTestId('living-mic');
    expect(mic).toHaveTextContent('Bấm để nói');
    fireEvent.click(mic);
    expect(c.joinVoice).toHaveBeenCalled();
    expect(c.toggleMute).not.toHaveBeenCalled();
    const live = comms({ inVoice: true });
    tell(live);
    expect(mic).toHaveTextContent('Mic đang bật');
    expect(mic).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(mic);
    expect(live.toggleMute).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('living-leave-voice'));
    expect(live.leaveVoice).toHaveBeenCalled();
    tell(comms({ inVoice: true, isMuted: true }));
    expect(mic).toHaveTextContent('Mic đang tắt');
  });

  it('shows new messages above the person who wrote them for a while, not the old ones', () => {
    vi.useFakeTimers();
    const mai = person('mai', 'Mai');
    const old = said('1', mai, 'Tin cũ');
    show(player(), comms({ people: [me, mai], messages: [old] }));
    expect(screen.queryByTestId('living-bubble')).toBeNull();
    tell(comms({ people: [me, mai], messages: [old, said('2', mai, '<b>Hay quá</b>')] }));
    const bubble = screen.getByTestId('living-bubble');
    expect(bubble).toHaveTextContent('<b>Hay quá</b>');
    expect(bubble.parentElement).toContainElement(screen.getByTestId('living-person-mai'));
    fireEvent.click(bubble);
    expect(props.onOpenChat).toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(40_000); });
    expect(screen.queryByTestId('living-bubble')).toBeNull();
  });

  it('sends a message and empties the box, but sends nothing when it is empty', () => {
    const c = comms();
    show(player(), c);
    const box = screen.getByTestId('living-message');
    fireEvent.click(screen.getByTestId('living-send'));
    fireEvent.change(box, { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('living-send'));
    expect(c.send).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: 'Chào' } });
    fireEvent.click(screen.getByTestId('living-send'));
    expect(c.send).toHaveBeenCalledWith('Chào');
    expect(box).toHaveValue('');
  });

  it('locks the music for a listener who may not control it, but keeps their own volume', () => {
    show(player({ canControl: false }), comms());
    for (const id of ['living-play', 'living-next', 'living-repeat']) expect(screen.getByTestId(id)).toBeDisabled();
    expect(screen.getByTestId('living-volume')).toBeEnabled();
  });

  it('says what to do when the browser holds the music back or a song fails', () => {
    const blocked = player({ needsTap: true });
    const view = show(blocked, comms());
    fireEvent.click(screen.getByTestId('living-unlock'));
    expect(blocked.unlock).toHaveBeenCalled();
    expect(screen.getByTestId('living-play')).toBeEnabled();
    view.unmount();
    const failed = player({ error: 'Không phát được.', queueLength: 1 });
    show(failed, comms());
    expect(screen.getByRole('alert')).toHaveTextContent('Không phát được.');
    fireEvent.click(screen.getByText('Thử tải lại'));
    expect(failed.retry).toHaveBeenCalled();
    fireEvent.click(screen.getByText('Qua bài tiếp'));
    expect(failed.next).toHaveBeenCalled();
  });

  it('draws the picture each person chose', () => {
    const [mai, lan, ha] = [person('mai', 'Mai'), person('lan', 'Lan'), person('ha', 'Hà')];
    show(player(), comms({ people: [me, mai, lan, ha] }), new Map([['mai', 'icon:cat'], ['lan', 'data:image/jpeg;base64,AAAA']]));
    const kind = (id: string) => screen.getByTestId(`living-person-${id}`).querySelector('[data-avatar]')!.getAttribute('data-avatar');
    expect([kind('mai'), kind('lan'), kind('ha')]).toEqual(['cat', 'photo', 'face']);
  });

  it('opens your own picture choices when you press yourself', () => {
    show(player(), comms());
    fireEvent.click(screen.getByTestId('living-person-me'));
    fireEvent.click(screen.getByTestId('avatar-icon-panda'));
    expect(screen.getByTestId('living-person-me').querySelector('[data-avatar="panda"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    expect(screen.queryByTestId('avatar-picker')).toBeNull();
  });
});
