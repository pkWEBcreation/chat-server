import { Friendship } from '../models/Friendship'

export function pairFilter(a: string, b: string) {
  return {
    $or: [
      { requester: a, addressee: b },
      { requester: b, addressee: a },
    ],
  }
}

export async function findPair(a: string, b: string) {
  return Friendship.findOne(pairFilter(a, b))
}

export async function areFriends(a: string, b: string) {
  const row = await Friendship.findOne({ status: 'accepted', ...pairFilter(a, b) })
  return Boolean(row)
}

export async function friendIds(userId: string) {
  const rows = await Friendship.find({
    status: 'accepted',
    $or: [{ requester: userId }, { addressee: userId }],
  }).select('requester addressee')
  return rows.map((row) => (String(row.requester) === userId ? String(row.addressee) : String(row.requester)))
}
