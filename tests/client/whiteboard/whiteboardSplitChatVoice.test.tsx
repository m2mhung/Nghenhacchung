import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { createDefaultRoomWhiteboard } from '../../../src/shared/whiteboardEngine';
import type { ChatMessage } from '../../../src/shared/types';
import { WhiteboardModal } from '../../../src/client/features/whiteboard';
import { ChatBox } from '../../../src/client/features/comms/ChatBox';

const room = { roomId: 'abc', participants: [{ userId: 'u', role: 'host', socketId: 's', nickname: 'Mai' }],
  whiteboard: createDefaultRoomWhiteboard() };
const upsert = vi.fn().mockResolvedValue({ok:true});
const socket = { id:'s', on:vi.fn(), off:vi.fn(), emit:vi.fn() };
vi.mock('../../../src/client/context/RoomContext.js', () => ({
  useRoom: () => ({ room, userId:'u', nickname:'Mai', socket, upsertWhiteboardElement:upsert }),
}));
const get = (id:string) => screen.getByTestId('whiteboard-'+id);
const click = (id:string) => fireEvent.click(get(id));
const close = vi.fn();
const msg = (id:string, senderId='peer'):ChatMessage => ({
  id, roomId:'abc', senderId, senderName:'Lan', text:id, createdAt:1, kind:'user',
});
const chat = { onSendMessage:vi.fn(), onSendReaction:vi.fn(), shareTeamFile:vi.fn().mockResolvedValue({ok:true}) };
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('innerWidth',1280);
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(
    new Proxy({}, {get:()=>vi.fn()}) as CanvasRenderingContext2D);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

it('keeps both chat surfaces independent and delegates voice to the room', async () => {
  const voice = { inVoice:false, isMuted:false, isJoining:false, isDeafened:false, connectedCount:0,
    speakingSocketIds:new Set(['local']), onJoinVoice:vi.fn(), onLeaveVoice:vi.fn(),
    onToggleMute:vi.fn(), onToggleDeafen:vi.fn() };
  const messages:ChatMessage[] = [{...msg('file'), attachment:{
    id:'f', fileName:'notes.txt', sizeBytes:4, fileKind:'code-text', mimeType:'text/plain',
    uploadedBy:'Lan', uploadedByUserId:'peer', uploadedAt:1, url:'/notes.txt',
  }}];
  const app = () => <><ChatBox {...chat} messages={[]} currentUserId="u" />
    <WhiteboardModal open onClose={close} comms={{...chat,messages,voice}} /></>;
  const view = render(app());
  expect(get('chat-sidebar').textContent).toContain('Trò chuyện & Tương tác');
  expect(get('canvas')).toBeTruthy();
  expect(get('chat-input')).not.toBe(screen.getByTestId('chat-input'));
  fireEvent.change(get('chat-input'),{target:{value:'Chào'}});
  click('chat-send-btn');
  click('reaction-btn-🔥');
  expect(chat.onSendMessage).toHaveBeenCalledWith('Chào');
  expect(chat.onSendReaction).toHaveBeenCalledWith('🔥');
  const files = [new File(['test'],'notes.txt')];
  await act(async()=>{fireEvent.change(get('chat-file-input'),{target:{files}})});
  await act(async()=>{fireEvent.drop(get('chat-message-list'),{dataTransfer:{files}})});
  await act(async()=>{fireEvent.paste(get('chat-input'),{clipboardData:{files}})});
  expect(chat.shareTeamFile).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByTestId('shared-file-pin-whiteboard-btn'));
  expect(await screen.findByText('Đã ghim thẻ tệp lên Bảng trắng!')).toBeTruthy();
  expect(upsert).toHaveBeenCalledWith(expect.objectContaining({pageId:room.whiteboard.activePageId,
    element:expect.objectContaining({kind:'sticky',category:'idea',text:expect.stringContaining('📎 notes.txt')})}));
  click('voice-join-btn');
  voice.inVoice=true;
  view.rerender(app());
  for(const action of ['mute','deafen','leave']) click('voice-'+action+'-btn');
  for(const fn of [voice.onJoinVoice,voice.onToggleMute,voice.onToggleDeafen,voice.onLeaveVoice])
    expect(fn).toHaveBeenCalledTimes(1);
});

it('counts only new peer messages, expires the preview and marks read on open',()=>{
  vi.useFakeTimers();
  const board = (...messages:ChatMessage[]) => <WhiteboardModal open onClose={close} comms={{...chat,messages}} />;
  const view=render(board(msg('old')));
  expect(get('modal').querySelectorAll(':scope > .wb-top, :scope > .wb-row')).toHaveLength(2);
  expect(get('modal').querySelectorAll('.wb-bottom')).toHaveLength(1);
  click('chat-collapse-btn');
  view.rerender(board(msg('old'),msg('self','u'),msg('local','s'),{...msg('sys'),kind:'system'},msg('one')));
  expect(get('chat-unread-badge').textContent).toBe('1');
  act(()=>vi.advanceTimersByTime(4500));
  expect(screen.queryByTestId('whiteboard-chat-preview-toast')).toBeNull();
  view.rerender(board(msg('one'),msg('two')));
  expect(get('chat-unread-badge').textContent).toBe('2');
  expect(get('chat-preview-toast').textContent).toBe('Lan: two');
  click('chat-preview-toast');
  expect(screen.queryByTestId('whiteboard-chat-unread-badge')).toBeNull();
  expect(get('chat-sidebar')).toBeTruthy();
});

it('opens a mobile drawer with standalone socket fallback and dismisses it before the board',()=>{
  vi.stubGlobal('innerWidth',375);
  render(<WhiteboardModal open onClose={close}/>);
  expect(screen.queryByTestId('whiteboard-chat-sidebar')).toBeNull();
  click('chat-toggle-btn');
  click('reaction-btn-🔥');
  expect(socket.emit).toHaveBeenCalledWith('chat:react',{emoji:'🔥'});
  click('chat-backdrop');
  expect(screen.queryByTestId('whiteboard-chat-sidebar')).toBeNull();
  click('chat-toggle-btn');
  fireEvent.keyDown(window,{key:'Escape'});
  expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(window,{key:'Escape'});
  expect(close).toHaveBeenCalledOnce();
});

it('resizes with pointer capture, clamps, snaps closed and restores the preferred width', () => {
  localStorage.setItem('nnc_wb_chat_width', 'invalid');
  render(<WhiteboardModal open onClose={close}/>);
  click('chat-toggle-btn');
  const bar = get('split-resizer');
  const sidebar = get('chat-sidebar');
  expect(sidebar.style.width).toBe('336px');
  const move = (clientX:number) => fireEvent.pointerMove(bar, { pointerId:1, clientX });
  fireEvent.pointerDown(bar, { pointerId:1, clientX:800, button:0 });
  move(700);
  expect(sidebar.style.width).toBe('436px');
  expect(localStorage.getItem('nnc_wb_chat_width')).toBe('436');
  move(200);
  expect(sidebar.style.width).toBe('640px');
  fireEvent.pointerUp(bar, { pointerId:1 });
  move(800);
  expect(sidebar.style.width).toBe('640px');
  fireEvent.pointerDown(bar, { pointerId:1, clientX:600, button:0 });
  move(1090);
  expect(sidebar.style.width).toBe('260px');
  move(1091);
  expect(screen.queryByTestId('whiteboard-chat-sidebar')).toBeNull();
  click('chat-toggle-btn');
  expect(get('chat-sidebar').style.width).toBe('640px');
  expect(localStorage.getItem('nnc_wb_chat_width')).toBe('640');
  localStorage.removeItem('nnc_wb_chat_width');
});

it('loads the saved width, adapts to the viewport and supports keyboard and double-click reset', () => {
  localStorage.setItem('nnc_wb_chat_width', '560');
  render(<WhiteboardModal open onClose={close}/>);
  click('chat-toggle-btn');
  const bar = get('split-resizer');
  expect(bar.getAttribute('aria-valuenow')).toBe('560');
  vi.stubGlobal('innerWidth', 1024);
  fireEvent.resize(window);
  expect(bar.getAttribute('aria-valuemax')).toBe('532');
  expect(get('chat-sidebar').style.width).toBe('532px');
  fireEvent.doubleClick(bar);
  expect(localStorage.getItem('nnc_wb_chat_width')).toBe('336');
  for (const [key, width] of [['ArrowLeft','360'], ['ArrowRight','336'], ['ArrowRight','312'], ['Enter','336']]) {
    fireEvent.keyDown(bar, { key });
    expect(bar.getAttribute('aria-valuenow')).toBe(width);
    expect(localStorage.getItem('nnc_wb_chat_width')).toBe(width);
  }
  vi.stubGlobal('innerWidth', 375);
  fireEvent.resize(window);
  expect(screen.queryByTestId('whiteboard-split-resizer')).toBeNull();
  expect(get('chat-sidebar').style.width).toBe('');
  localStorage.removeItem('nnc_wb_chat_width');
});
