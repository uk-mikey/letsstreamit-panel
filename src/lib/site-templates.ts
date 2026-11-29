/**
 * Ready-made DJ websites for the Website tab.
 *
 * A template is only *copy*: a headline, intro, bio, styles, links and pages.
 * Applying one fills the editor's draft; nothing is stored or published until
 * the owner presses **Save website**, and it deliberately never carries an
 * `enabled`, an email or the automatic-section switches — those are the
 * station's settings, not the template's. So the worst a mis-click can do is
 * replace text the owner has not saved yet, which the editor asks about first.
 *
 * The copy is deliberately short: a template is a shape to edit, not a finished
 * site, and a page of prose is harder to replace than a paragraph. Every value
 * fits the caps in `site-shared.ts` (headline 80, intro 240, about 8000, 10
 * styles of 30 chars, 12 links, 8 pages) and `scripts/verify-site-templates.ts`
 * checks that through the same parsers the save path uses.
 *
 * Client-safe by design (type-only imports from site-shared): the editor is a
 * client component, so nothing here may reach `pg`.
 */
import type { SiteLink, SitePageDraft } from "./site-shared";

export type SiteTemplate = {
  id: string;
  name: string;
  /** Decorative, like the section icons — the name is what is read. */
  icon: string;
  headline: string;
  intro: string;
  about: string;
  genres: string;
  bookingNote: string;
  links: SiteLink[];
  pages: SitePageDraft[];
};

/**
 * The shape of a template, for the picker: the headline it would set, its page
 * names in order and how many links it brings. Every template has at least two
 * links, so the count needs no singular form.
 */
export function templatePreview(template: SiteTemplate): {
  headline: string;
  pages: string;
  links: string;
} {
  return {
    headline: template.headline,
    pages: template.pages.map((page) => page.title).join(" · "),
    links: `${template.links.length} links`,
  };
}

const SOUNDCLOUD = { label: "SoundCloud", url: "https://soundcloud.com" };
const MIXCLOUD = { label: "Mixcloud", url: "https://www.mixcloud.com" };
const INSTAGRAM = { label: "Instagram", url: "https://www.instagram.com" };
const YOUTUBE = { label: "YouTube", url: "https://www.youtube.com" };

export const SITE_TEMPLATES: SiteTemplate[] = [
  {
    id: "club-night",
    name: "Club night",
    icon: "🌃",
    headline: "Warehouse nights, warm-up to close.",
    intro: "House at the start, something harder by the end. Resident and guest sets, vinyl or CDJs.",
    about:
      "Twenty years of back rooms and late licences. Read the room, keep it moving, never play the same set twice.",
    genres: "House, Techno, Breakbeat, Garage",
    bookingNote: "Date, room and slot — I will reply with availability and a fee.",
    links: [SOUNDCLOUD, MIXCLOUD, INSTAGRAM],
    pages: [
      {
        slug: "mixes",
        title: "Mixes",
        body: "A new mix most months — warm-up, peak time, after-hours. Everything is on SoundCloud; ask for a download if you need one for a pitch.",
      },
      {
        slug: "bookings",
        title: "Bookings",
        body: "Clubs, bars and private parties. I bring headphones, a backup USB and needles; the venue brings the booth and monitors.",
      },
      {
        slug: "past-gigs",
        title: "Past gigs",
        body: "Basement clubs, rooftop bars and one very loud wedding. A running list lives on the socials.",
      },
    ],
  },
  {
    id: "radio-show",
    name: "Weekly radio show",
    icon: "📻",
    headline: "Fridays, 8–10pm — the long way round.",
    intro: "Two hours of new music, old favourites and a guest every other week. Broadcast live, archived here.",
    about:
      "The show started as a favour for a friend's station and became the best two hours of my week. A stack of records, a theme, and room to abandon both.",
    genres: "Soul, Jazz, Disco, Boogie",
    bookingNote: "Guest slots and label takeovers: email with who you are and what you would bring.",
    links: [MIXCLOUD, INSTAGRAM],
    pages: [
      {
        slug: "the-show",
        title: "The show",
        body: "Two hours every Friday, live, then archived here. New releases first; older records that fit the week's theme second.",
      },
      {
        slug: "guests",
        title: "Guests",
        body: "DJs, producers and the occasional record-shop owner pick half the music and talk about what they are working on.",
      },
      {
        slug: "requests",
        title: "Requests",
        body: "Send a track and one line about why it belongs on the show. A stream link is perfect — no attachments.",
      },
    ],
  },
  {
    id: "producer",
    name: "Producer / live sets",
    icon: "🎛️",
    headline: "Hardware sets, built on the fly.",
    intro:
      "Live improvisation on drum machines and synths — no laptop, no pre-arranged set. Releases, rig notes and booking.",
    about:
      "Tracks made in a small room full of cables, played differently every time. A sampler, two synths and a delay pedal I refuse to replace.",
    genres: "Electro, Acid, Ambient, IDM",
    bookingNote: "Live sets and workshops; I can bring a pared-back rig for small rooms.",
    links: [
      { label: "Bandcamp", url: "https://bandcamp.com" },
      SOUNDCLOUD,
      INSTAGRAM,
    ],
    pages: [
      {
        slug: "releases",
        title: "Releases",
        body: "Singles and EPs on small labels, plus a few self-released. Everything is on Bandcamp; email for promos.",
      },
      {
        slug: "live-setup",
        title: "Live setup",
        body: "Two drum machines, a mono synth, a sampler and a pedalboard into a stereo DI. A metre of table, two sockets, a monitor feed.",
      },
      {
        slug: "contact",
        title: "Contact",
        body: "Labels, promoters, sync and workshops. A date and a budget save a round of email.",
      },
    ],
  },
  {
    id: "wedding-events",
    name: "Weddings & events",
    icon: "💍",
    headline: "Your night, your soundtrack.",
    intro:
      "Weddings, parties and corporate nights planned around the people in the room — from dinner jazz to the last song.",
    about:
      "Hundreds of events, from barn weddings to awards dinners. The best compliment is a dance floor that stays full through the buffet.",
    genres: "Soul, Funk, Disco, Pop, House",
    bookingNote: "Quoted per date, travel included within 50 miles. Summer Saturdays go early.",
    links: [INSTAGRAM, YOUTUBE],
    pages: [
      {
        slug: "services",
        title: "Services",
        body: "Ceremony sound, drinks, dinner and the party — or just the party. Microphones for speeches and a second system for another room.",
      },
      {
        slug: "packages",
        title: "Packages",
        body: "Evening only, full day, or ceremony to last dance. Every quote includes a planning call, a shared request list and backup gear.",
      },
      {
        slug: "faq",
        title: "FAQ",
        body: "Requests are welcome within reason. Playlists are a guide, not a script. Speech mics are in the full-day package, and there is a spare of everything that matters.",
      },
      {
        slug: "contact",
        title: "Contact",
        body: "The date, the venue, roughly how many people and the kind of night you want — I will reply with availability and a quote.",
      },
    ],
  },
  {
    id: "lofi-chill",
    name: "Lo-fi & chill",
    icon: "🌙",
    headline: "Beats for the late shift.",
    intro: "Dusty loops, soft keys and rain — music for studying, working and not thinking too hard.",
    about:
      "A stream built for background listening: no drops, no shouting, nothing that asks for your attention. Made in the room or found at the back of a record shop.",
    genres: "Lo-fi, Chillhop, Ambient, Jazz",
    bookingNote: "",
    links: [SOUNDCLOUD, YOUTUBE],
    pages: [
      {
        slug: "about",
        title: "About",
        body: "A one-person station in a spare room. The stream runs most evenings and loops the archive when I am asleep.",
      },
      {
        slug: "playlists",
        title: "Playlists",
        body: "Long-form collections for study, rain and the 2am drive. They live on the YouTube channel linked above.",
      },
      {
        slug: "requests",
        title: "Requests",
        body: "Send a mood rather than a title — \"something for a rainy commute\" works better than a song name.",
      },
    ],
  },
  {
    id: "dnb-underground",
    name: "Drum & bass",
    icon: "🥁",
    headline: "Rolling breaks, no filler.",
    intro: "Liquid to jungle, 170 all night. Resident sets and guest slots from the crew.",
    about:
      "A crew first, a DJ second. We started throwing parties in a basement because nobody else would book the music we wanted to hear.",
    genres: "Drum & Bass, Jungle, Liquid, Halftime",
    bookingNote: "Crew bookings for club nights and festivals — two DJs and a host, or a solo set.",
    links: [SOUNDCLOUD, MIXCLOUD, INSTAGRAM],
    pages: [
      {
        slug: "mixes",
        title: "Mixes",
        body: "Studio mixes and rougher recordings from the club. New ones go up on SoundCloud first, then here.",
      },
      {
        slug: "crew",
        title: "Crew",
        body: "Three DJs, one host, and friends who turn up with a bag of dubs. Each of us plays a different corner of the sound.",
      },
      {
        slug: "bookings",
        title: "Bookings",
        body: "Clubs, festivals and warehouse parties. We travel with needles and a USB backup; the venue provides the booth.",
      },
    ],
  },
  {
    id: "talk-podcast",
    name: "Talk & podcast",
    icon: "🎙️",
    headline: "Conversations over good music.",
    intro:
      "Long-form interviews with people who make, play or write about music — plus the records they bring.",
    about:
      "The show began as a late-night habit: one guest, one turntable, no plan. Recorded in one take, edited lightly, ending with the guest's five favourite records.",
    genres: "Talk, Soul, Jazz, Electronic",
    bookingNote: "Pitch a guest or a story with a couple of lines about who and why.",
    links: [
      { label: "Spotify", url: "https://open.spotify.com" },
      YOUTUBE,
      INSTAGRAM,
    ],
    pages: [
      {
        slug: "episodes",
        title: "Episodes",
        body: "Every episode is in the podcast feed linked above, with show notes and the guest's record picks.",
      },
      {
        slug: "guests",
        title: "Guests",
        body: "Producers, DJs, journalists, shop owners and stubborn collectors. If you have a story about a record, this is the place for it.",
      },
      {
        slug: "about",
        title: "About",
        body: "One host, one guest, two hours, recorded in a small studio with too many records in it. The guest picks the music between the talking.",
      },
    ],
  },
  {
    id: "community-radio",
    name: "Community radio",
    icon: "🏙️",
    headline: "Local music, every week.",
    intro:
      "A weekly hour for the bands, producers and promoters in this town — with the gig guide and a first play for new releases.",
    about:
      "Community radio is where most of us started, and still the best place to hear what is happening two streets away. If it was made here, it gets a listen.",
    genres: "Indie, Punk, Hip-Hop, Folk, Electronic",
    bookingNote: "Submissions and guest slots: send a stream link, not an attachment.",
    links: [INSTAGRAM, YOUTUBE],
    pages: [
      {
        slug: "the-show",
        title: "The show",
        body: "One hour a week: new local releases, a gig guide and a guest from the scene. Everything played is listed afterwards.",
      },
      {
        slug: "local-artists",
        title: "Local artists",
        body: "A rotating spotlight on the bands, bedroom producers, promoters and venues that keep the scene going.",
      },
      {
        slug: "submit-music",
        title: "Submit music",
        body: "A stream link, the artist name and where you are from. If it fits the show, it goes on the list.",
      },
    ],
  },
  {
    id: "vinyl-only",
    name: "Vinyl only",
    icon: "💿",
    headline: "All vinyl, all night.",
    intro: "No laptop, no requests for the radio edit — just records, a pair of turntables and a stack of crates.",
    about:
      "I buy records for the covers and keep them for the B-sides. Soul, funk, disco, and the strange middle ground between them.",
    genres: "Soul, Funk, Disco, Boogie, Afrobeat",
    bookingNote: "Vinyl-only sets for bars and listening rooms. Two turntables required; I bring needles.",
    links: [
      MIXCLOUD,
      INSTAGRAM,
      { label: "Discogs", url: "https://www.discogs.com" },
    ],
    pages: [
      {
        slug: "crates",
        title: "Crates",
        body: "What is in the bag this month: new finds, reissues and records that never left. Requests are welcome if it is already in the crate.",
      },
      {
        slug: "about",
        title: "About",
        body: "Twenty years of buying records and a spare room that proves it. I play out a few times a month, mostly where people came to listen.",
      },
      {
        slug: "bookings",
        title: "Bookings",
        body: "Bars, listening rooms and the odd wedding that asked for vinyl. Tell me the room and the hours.",
      },
    ],
  },
  {
    id: "festival",
    name: "Festivals & stages",
    icon: "🎪",
    headline: "Big rooms, bigger moments.",
    intro:
      "Festival and stage sets for daylight crowds and late-night tents — plus the production notes promoters ask for.",
    about:
      "I have opened stages, closed them, and played the slot where everyone is queuing for food. A main stage in daylight is a different job from a 2am tent.",
    genres: "House, Techno, Disco, Breakbeat",
    bookingNote: "Rider, tech spec and travel notes available on request.",
    links: [SOUNDCLOUD, INSTAGRAM, YOUTUBE],
    pages: [
      {
        slug: "rider",
        title: "Rider",
        body: "Two CDJs and a mixer, or turntables if the stage has them. Booth monitor, two sockets, a table at the right height. Water, a hot meal, somewhere for a bag.",
      },
      {
        slug: "past-stages",
        title: "Past stages",
        body: "Tents, warehouses and main stages. References and recordings for a specific slot on request.",
      },
      {
        slug: "enquiries",
        title: "Enquiries",
        body: "Date, stage, set length and the production contact. I will reply with availability, fee and travel.",
      },
    ],
  },
];
