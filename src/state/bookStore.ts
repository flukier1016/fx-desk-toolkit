/** 头寸簿存档:头寸簿页读写,风险阶梯页只读 */
import { load } from "./store";
import { parseBook, type Position } from "../lib/book";

export const BOOK_KEY = "fx-book-v1";
export const loadBook = (mkt: { pair: string; S: number }, onBad?: () => void): Position[] =>
  load<Position[]>(BOOK_KEY, (r) => (Array.isArray(r) ? parseBook(r, mkt, Date.now()) : null), [], onBad);
