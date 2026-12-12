// Uscita dalla tessera: il cookie e' httpOnly, il browser non puo' cancellarlo da solo.
import { cookieCardCancella } from '@/lib/serverAuth'

export default function handler(req, res) {
  res.setHeader('Set-Cookie', cookieCardCancella())
  return res.status(200).json({ ok: true })
}
