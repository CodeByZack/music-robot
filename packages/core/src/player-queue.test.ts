import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createQueue,
  currentId,
  isFinished,
  jumpTo,
  next,
  playNext,
  prev,
  setMode,
} from './player-queue.ts';

/** 固定种子，测试才可复现。 */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const IDS = [10, 20, 30, 40, 50];

test('顺序模式：order 是自然序，光标在起点', () => {
  const q = createQueue(IDS);
  assert.deepEqual(q.order, [0, 1, 2, 3, 4]);
  assert.equal(q.cursor, 0);
  assert.equal(currentId(q), 10);
  assert.equal(isFinished(q), false);
});

test('可以从指定曲目开始', () => {
  const q = createQueue(IDS, 'order', 30);
  assert.equal(q.cursor, 2);
  assert.equal(currentId(q), 30);
});

test('next 走到末尾 → 光标等于长度、currentId 为 null、isFinished', () => {
  let q = createQueue(IDS);
  for (let i = 0; i < 4; i++) q = next(q);
  assert.equal(currentId(q), 50, '第 5 首应该是 50');
  q = next(q);
  assert.equal(q.cursor, q.order.length);
  assert.equal(currentId(q), null);
  assert.equal(isFinished(q), true);
  // 到底之后再按 next 不变（不会越界）
  assert.deepEqual(next(q), q);
});

test('列表循环：到底回绕到第一首', () => {
  let q = createQueue(IDS, 'repeat-all');
  for (let i = 0; i < 5; i++) q = next(q);
  assert.equal(currentId(q), 10);
  assert.equal(isFinished(q), false, '循环模式永远不算放完');
});

test('单曲循环：next 不动光标', () => {
  const q = createQueue(IDS, 'repeat-one');
  assert.deepEqual(next(q), q);
  assert.equal(currentId(q), 10);
  assert.equal(isFinished(q), false);
});

test('prev 在开头不回绕（回绕只属于「下一首到底」）', () => {
  const q = createQueue(IDS);
  assert.deepEqual(prev(q), q);
  const at2 = next(next(q));
  assert.equal(currentId(at2), 30);
  assert.equal(currentId(prev(at2)), 20);
});

test('随机模式：起始曲目固定在第 0 位，其余是同一批下标的排列', () => {
  const q = createQueue(IDS, 'shuffle', 30, seeded(7));
  assert.equal(currentId(q), 30, '起始曲目必须还在原地');
  assert.deepEqual(
    [...q.order].sort((a, b) => a - b),
    [0, 1, 2, 3, 4],
    '不能丢下标也不能重复',
  );
});

test('切到随机：**当前这首歌不能跳**（天真实现最容易在这里出错）', () => {
  let q = createQueue(IDS);
  q = next(next(q));
  const before = currentId(q);
  assert.equal(before, 30);

  const shuffled = setMode(q, 'shuffle', seeded(3));
  assert.equal(currentId(shuffled), before, '按随机键不该把正在放的歌换掉');
  assert.equal(shuffled.cursor, 0, '当前曲被挪到 order 第 0 位');
});

test('切回顺序：光标落在当前曲目的自然位置上，不是回到 0', () => {
  let q = createQueue(IDS);
  q = next(next(next(q))); // 40
  const shuffled = setMode(q, 'shuffle', seeded(11));
  const back = setMode(shuffled, 'order');
  assert.equal(currentId(back), 40);
  assert.deepEqual(back.order, [0, 1, 2, 3, 4]);
  assert.equal(back.cursor, 3);
});

test('重复设置同一个模式是 no-op（返回同一个对象）', () => {
  const q = createQueue(IDS, 'shuffle', undefined, seeded(1));
  assert.equal(setMode(q, 'shuffle'), q);
});

test('jumpTo 能在随机序里正确定位', () => {
  const q = createQueue(IDS, 'shuffle', 10, seeded(5));
  const jumped = jumpTo(q, 40);
  assert.equal(currentId(jumped), 40);
  // 跳到已经在放的那首 → 状态不变
  assert.equal(jumpTo(jumped, 40), jumped);
  // 不在队列里 → 原样返回
  assert.equal(jumpTo(jumped, 999), jumped);
});

test('空队列不炸', () => {
  const q = createQueue([]);
  assert.equal(currentId(q), null);
  assert.deepEqual(next(q), q);
  assert.deepEqual(prev(q), q);
  assert.equal(isFinished(q), true, '空队列没有任何可放的，算放完');
});

test('随机源真的被用了（换种子结果不同）', () => {
  const a = createQueue(IDS, 'shuffle', 10, seeded(1)).order;
  const b = createQueue(IDS, 'shuffle', 10, seeded(2)).order;
  assert.notDeepEqual(a, b, '两个种子给出同样的顺序，说明 rand 没接上');
});

test('下一首播放：队列里没有它 → 插到光标后一格，当前曲目不变', () => {
  const q = createQueue(IDS, 'order', 20); // cursor 1，正在放 20
  const r = playNext(q, 99);
  assert.equal(currentId(r), 20, '插入不能换掉正在放的这首');
  assert.deepEqual(r.trackIds, [10, 20, 30, 40, 50, 99]);
  assert.equal(currentId(next(r)), 99, '按下一首就到它');
  // 再下一首回到原来排第二的那首（30），队列其余顺序没乱
  assert.equal(currentId(next(next(r))), 30);
});

test('下一首播放：已在队列里、排在后面 → 挪到光标后一格', () => {
  const q = createQueue(IDS, 'order', 10); // cursor 0
  const r = playNext(q, 30);
  assert.equal(currentId(r), 10);
  assert.equal(currentId(next(r)), 30);
  assert.deepEqual(r.trackIds, IDS, 'trackIds 保持加入顺序，不动');
  assert.equal(r.order.length, IDS.length, '没有重复插入');
});

test('下一首播放：已在队列里、排在光标前面 → 光标要跟着减一格', () => {
  const q = createQueue(IDS, 'order', 50); // cursor 4，正在放 50
  const r = playNext(q, 10);
  assert.equal(currentId(r), 50, '移除前面的元素后不能跳到别的歌上');
  assert.equal(currentId(next(r)), 10);
});

test('下一首播放：当前这首 / 本来就在下一格 → 返回同一个对象', () => {
  const q = createQueue(IDS, 'order', 20); // cursor 1，下一格是 30
  assert.equal(playNext(q, 20), q, '正在放的这首不该被"插到下一首"');
  assert.equal(playNext(q, 30), q, '它已经是下一首了');
});

test('下一首播放：空队列 / 已放完 → 直接拿它开一个新队列', () => {
  const empty = playNext(createQueue([]), 10);
  assert.equal(currentId(empty), 10);
  assert.deepEqual(empty.trackIds, [10]);

  let done = createQueue(IDS);
  for (let i = 0; i < IDS.length; i++) done = next(done);
  assert.equal(currentId(done), null);
  const again = playNext(done, 30);
  assert.equal(currentId(again), 30);
});

test('下一首播放：随机模式不重洗，只在当前格后面插一格', () => {
  const q = createQueue(IDS, 'shuffle', 20, seeded(7));
  const r = playNext(q, 10); // 10 在队列里（下标 0）
  assert.equal(currentId(r), 20, '随机序里的当前曲目不能被换掉');
  assert.equal(currentId(next(r)), 10);
  // 其余元素的相对顺序保持不变
  const without = r.order.filter((i) => i !== 0);
  assert.deepEqual(
    without,
    q.order.filter((i) => i !== 0),
    '除了被挪的那一首，随机序不该被打乱',
  );
});
