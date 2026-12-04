import { ArrowLeft, BadgeCheck, Eye, LockKeyhole, ShieldCheck, Trash2, UserCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useSeoMeta } from '@unhead/react';

interface Section {
  icon: typeof ShieldCheck;
  title: string;
  items: string[];
}

const SECTIONS: Section[] = [
  {
    icon: UserCheck,
    title: 'Consent and age',
    items: [
      'Only adults (18 or older) may post on Velvet, and only creators who have opted in can publish.',
      'Only share people who are in the content and have agreed to be shown. Never post someone else’s images without their permission.',
      'Do not post anything involving minors, or content that looks like it does. This is an absolute rule with no exceptions.',
    ],
  },
  {
    icon: Eye,
    title: 'Labeling and blurred media',
    items: [
      'Every Velvet post is marked 18+. Media stays blurred until a viewer chooses to see it.',
      'Do not try to get around the blur, the 18+ mark, or the content warning.',
    ],
  },
  {
    icon: LockKeyhole,
    title: 'Paid and locked content',
    items: [
      'Locked posts and galleries must be priced in sats, and paid unlocks must match the listed price exactly.',
      'Do not promise paid content that you will not deliver, and do not use locked posts to hide anything illegal.',
    ],
  },
  {
    icon: ShieldCheck,
    title: 'Respect and safety',
    items: [
      'No harassment, threats, doxxing, or sharing private information about anyone.',
      'No non-consensual content, including intimate images shared without the subject’s consent.',
      'No scams, phishing, or attempts to get payments under false pretenses.',
    ],
  },
  {
    icon: Trash2,
    title: 'Removing content',
    items: [
      'Creators can remove their own photos and videos from Velvet at any time.',
      'Removal stops Velvet from showing the item. The original event stays on Nostr and other apps may still show it, so think before you post.',
    ],
  },
];

export default function GuidelinesPage() {
  useSeoMeta({
    title: 'Guidelines — Velvet',
    description: 'Velvet community guidelines: consent, age, labeling, paid content, respect, and removing content.',
  });

  return (
    <main className="profile-page velvet-app">
      <header className="profile-topbar">
        <Link className="profile-back" to="/"><ArrowLeft size={17} /> Velvet</Link>
        <span className="profile-top-brand">Community guidelines</span>
        <div className="profile-top-actions"><Link className="profile-home" to="/">Home</Link></div>
      </header>

      <div className="profile-content">
        <section className="profile-hero guidelines-hero">
          <span className="eyebrow"><BadgeCheck size={13} /> OUR RULES</span>
          <h1>Good boundaries. Better community.</h1>
          <p>
            Velvet is a space for independent adult creators and the people who follow them. These guidelines explain what is allowed, what is not, and how content is handled.
          </p>
        </section>

        <div className="guidelines-grid">
          {SECTIONS.map(({ icon: Icon, title, items }) => (
            <section key={title} className="profile-section guidelines-card">
              <div className="guidelines-card-head">
                <div className="guide-symbol"><Icon size={17} /></div>
                <h2>{title}</h2>
              </div>
              <ul>
                {items.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </section>
          ))}
        </div>

        <section className="profile-section guidelines-card guidelines-enforcement">
          <h2>What happens if a rule is broken</h2>
          <p>
            Velvet can hide content, restrict a profile, or stop showing a creator in discovery. Velvet cannot delete data that is already on Nostr relays or in other apps. Report anything that breaks these rules, and do not share it further.
          </p>
        </section>

        <div className="profile-disclaimer"><ShieldCheck size={15} /> Creator status is self-identified, not independently verified. These guidelines describe how Velvet itself behaves. Nostr is a public network, so anything posted may be copied elsewhere.</div>
      </div>

      <footer className="profile-footer">
        <Link to="/">Velvet</Link>
        <span>Independent by nature · Built on Nostr</span>
        <a href="https://shakespeare.diy" target="_blank" rel="noreferrer">Vibed with Shakespeare</a>
      </footer>
    </main>
  );
}
