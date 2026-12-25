/** 头寸簿存档:头寸簿页读写,风险阶梯页只读。onBad 收到读不懂的笔数;整份都读不懂时是 0 */
import { load } from "./store";
import { parseBook, type Position } from "../lib/book";

export const BOOK_KEY = "fx-book-v1";
export function loadBook(mkt: { pair: string; S: number }, onBad?: (n: number) => void): Position[] {
  let lost = 0;
  return load<Position[]>(BOOK_KEY, (r, partial) => {
    if (!Array.isArray(r)) return null;
    const book = parseBook(r, mkt, Date.now());
    lost = r.length - book.length;
    if (lost) partial(); // 有几笔读不懂:读得懂的照常载入
    return book;
  }, [], () => onBad?.(lost));
}
