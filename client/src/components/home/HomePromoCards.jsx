import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PROMO_CARDS_MANIFEST, PROMO_CARD_SLOTS, parsePromoCards, promoCardRows } from '../../pages/home/promoCards';
import { HOME_BORDER } from '../../pages/home/homeTheme';

// One request per page load, shared by every slot on the page.
let manifestRequest = null;
function loadManifest() {
  if (!manifestRequest) {
    manifestRequest = fetch(PROMO_CARDS_MANIFEST, { cache: 'no-cache' })
      .then(r => (r.ok && (r.headers.get('content-type') || '').includes('json') ? r.json() : null))
      .catch(() => null);
  }
  return manifestRequest;
}

function PromoCard({ card }) {
  const img = (
    <img
      src={card.image}
      alt={card.alt}
      loading="lazy"
      decoding="async"
      width={card.width}
      height={card.height}
      style={{ aspectRatio: `${card.width} / ${card.height}` }}
      className="block w-full h-auto object-cover transition-transform duration-300 group-hover:scale-[1.02]"
    />
  );
  const cls = 'group block rounded-xl overflow-hidden';
  const style = { border: `1px solid ${HOME_BORDER}` };
  return card.to
    ? <Link to={card.to} className={cls} style={style}>{img}</Link>
    : <div className={cls} style={style}>{img}</div>;
}

/**
 * Operator promo cards for one landing slot (see pages/home/promoCards.js);
 * renders nothing without a manifest or without cards for the slot.
 */
export default function HomePromoCards({ slot = PROMO_CARD_SLOTS.END }) {
  const [cards, setCards] = useState([]);

  useEffect(() => {
    let cancelled = false;
    loadManifest().then(data => { if (!cancelled) setCards(parsePromoCards(data, slot)); });
    return () => { cancelled = true; };
  }, [slot]);

  if (!cards.length) return null;

  return (
    <section aria-label="Promotions" className="px-4 mt-[19px] flex flex-col gap-3 lg:gap-4">
      {promoCardRows(cards).map(row => (
        <div
          key={row.cards[0].id}
          className="grid grid-cols-1 gap-3 lg:gap-4 sm:[grid-template-columns:var(--promo-cols)]"
          style={{ '--promo-cols': row.columns }}
        >
          {row.cards.map(card => <PromoCard key={card.id} card={card} />)}
        </div>
      ))}
    </section>
  );
}
