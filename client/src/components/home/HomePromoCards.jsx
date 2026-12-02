import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PROMO_CARDS_MANIFEST, parsePromoCards } from '../../pages/home/promoCards';
import { HOME_BORDER } from '../../pages/home/homeTheme';

/** Operator promo cards (see pages/home/promoCards.js); renders nothing without a manifest. */
export default function HomePromoCards() {
  const [cards, setCards] = useState([]);

  useEffect(() => {
    let cancelled = false;
    fetch(PROMO_CARDS_MANIFEST, { cache: 'no-cache' })
      .then(r => (r.ok && (r.headers.get('content-type') || '').includes('json') ? r.json() : null))
      .then(data => { if (!cancelled) setCards(parsePromoCards(data)); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  if (!cards.length) return null;

  return (
    <section aria-label="Promotions" className="px-4 mt-[19px] grid grid-cols-1 sm:grid-cols-2 gap-3 lg:gap-4">
      {cards.map(card => {
        const img = (
          <img
            src={card.image}
            alt={card.alt}
            loading="lazy"
            decoding="async"
            width={1792}
            height={1024}
            className="block w-full h-auto aspect-[7/4] object-cover transition-transform duration-300 group-hover:scale-[1.02]"
          />
        );
        const cls = 'group block rounded-xl overflow-hidden';
        const style = { border: `1px solid ${HOME_BORDER}` };
        return card.to
          ? <Link key={card.id} to={card.to} className={cls} style={style}>{img}</Link>
          : <div key={card.id} className={cls} style={style}>{img}</div>;
      })}
    </section>
  );
}
