/** No 0/o or 1/i/l, so a code that is read out or typed by hand stays unambiguous. */
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
/** 31^8 (about 850 billion) codes: strangers cannot find a room by trying codes. */
const CODE_LENGTH = 8;

export const ROOM_CODE_REGEX = new RegExp(`^r-[${ALPHABET}]{${CODE_LENGTH}}$`);

/** Code of a new room. Shorter codes and custom names from older links remain valid room ids. */
export function generateRoomCode(): string {
  // Higher bytes would make the first letters of the alphabet more likely.
  const limit = 256 - (256 % ALPHABET.length);
  let code = '';
  while (code.length < CODE_LENGTH) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    if (byte < limit) code += ALPHABET[byte % ALPHABET.length];
  }
  return `r-${code}`;
}
