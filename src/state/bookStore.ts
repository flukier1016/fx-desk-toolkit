/** 头寸簿存档:头寸簿页读写,风险阶梯页只读 */
import { load } from "./store";
import { parseBook, type Position } from "../lib/book";

export const BOOK_KEY = "fx-book-v1";
export const loadBook = (mkt: { pair: string; S: number }, onBad?: () => void): Position[] =>
  load<Position[]>(BOOK_KEY, (r, partial) => {
    if (!Array.isArray(r)) return null;
    const book = parseBook(r, mkt, Date.now());
    if (book.length < r.length) partial(); // 有几笔读不懂:读得懂的照常载入
    return book;
  }, [], onBad);
