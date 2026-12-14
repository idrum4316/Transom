#!/usr/bin/env bash
# Builds a small repository with several branches, a merge, tags, a remote, a
# stash and uncommitted changes. Handy for trying transom and for screenshots.
#
#   scripts/demo-repo.sh /tmp/demo     # creates /tmp/demo/atlas-web
set -euo pipefail

dest=${1:?usage: demo-repo.sh <empty-directory>}
mkdir -p "$dest"
dest=$(cd "$dest" && pwd)
if [ -e "$dest/atlas-web" ] || [ -e "$dest/origin.git" ]; then
  echo "demo-repo: $dest already holds a demo; remove it first" >&2
  exit 1
fi

git init -q --bare -b main "$dest/origin.git"
git init -q -b main "$dest/atlas-web"
cd "$dest/atlas-web"
git config user.name "You"
git config user.email "you@example.com"
git config commit.gpgsign false
git remote add origin "$dest/origin.git"

# commit <author> <when> <message...>
commit() {
  local who=$1 when=$2
  shift 2
  local email
  email=$(echo "$who" | tr 'A-Z ' 'a-z.')@example.com
  local stamp
  stamp=$(date -d "$when" '+%s %z')
  git add -A
  GIT_AUTHOR_NAME=$who GIT_AUTHOR_EMAIL=$email GIT_AUTHOR_DATE=$stamp \
    GIT_COMMITTER_NAME=$who GIT_COMMITTER_EMAIL=$email GIT_COMMITTER_DATE=$stamp \
    git commit -q --allow-empty "$@"
}

mkdir -p src/checkout/__tests__ src/config src/cart src/search src/auth docs

cat > src/checkout/PaymentStep.tsx <<'EOF'
import { useCart } from '../cart/useCart';
import { Step } from './Step';
import { CardForm } from './CardForm';

export function PaymentStep({ onConfirm }) {
  const { total } = useCart();

  const currency = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  });

  if (total === 0) {
    return (
      <Step title="Payment">
        <p>Your cart is empty.</p>
      </Step>
    );
  }

  return (
    <Step title="Payment">
    <CardForm onSubmit={onConfirm} />
    </Step>
  );
}

export function PaymentSummary({ lines }) {
  return (
    <ul className="summary">
      {lines.map((line) => (
        <li key={line.id}>
          <span>{line.label}</span>
          <span>{line.amount}</span>
        </li>
      ))}
    </ul>
  );
}

export const PAYMENT_STEP_ID = 'payment';
EOF
cat > src/checkout/Step.tsx <<'EOF'
export function Step({ title, children }) {
  return (
    <section className="step">
      <h2>{title}</h2>
      {children}
    </section>
  );
}
EOF
cat > src/checkout/__tests__/PaymentStep.test.tsx <<'EOF'
import { render, screen } from '@testing-library/react';
import { PaymentStep } from '../PaymentStep';

test('renders the card form', () => {
  render(<PaymentStep onConfirm={() => {}} />);
  expect(screen.getByRole('form')).toBeInTheDocument();
});

test('shows an empty state', () => {
  render(<PaymentStep onConfirm={() => {}} />);
  expect(screen.queryByText('Your cart is empty.')).toBeNull();
});
EOF
cat > src/config/flags.ts <<'EOF'
const flags = {
  newCart: true,
  searchIndex: false,
};

export function useFlag(name: keyof typeof flags) {
  return flags[name];
}
EOF
cat > src/cart/useCart.ts <<'EOF'
export function useCart() {
  return { total: 4200, lines: [] };
}
EOF
printf '# atlas-web\n\nStorefront for Atlas.\n' > README.md
printf '# Changelog\n\n## 2.3.2\n\n- Fix cart rounding\n' > CHANGELOG.md
printf '{\n  "name": "atlas-web",\n  "version": "2.3.2",\n  "dependencies": {\n    "react": "19.1.0"\n  }\n}\n' > package.json
commit "Jonah Reyes" "23 days ago 10:00" -m "Release 2.3.2"
git tag v2.3.2

printf "export const csp = \"frame-src 'self' https://pay.example.com\";\n" > src/config/csp.ts
commit "Lena Brandt" "9 days ago 14:00" -m "Tighten CSP for payment iframe"

printf 'const queue = [];\n\nexport function track(event) {\n  queue.push(event);\n  if (queue.length >= 20) flush();\n}\n\nfunction flush() {\n  navigator.sendBeacon("/events", JSON.stringify(queue.splice(0)));\n}\n' > src/analytics.ts
commit "Dev Patel" "8 days ago 11:00" -m "Migrate analytics to event batching"

printf 'export function CartSkeleton() {\n  return <div className="skeleton" aria-busy="true" />;\n}\n' > src/cart/CartSkeleton.tsx
commit "Sam Ortiz" "7 days ago 15:00" -m "Add skeleton loaders to cart drawer"

printf "import { useCart } from '../useCart';\n\ntest('totals are stable', () => {\n  expect(useCart().total).toBe(4200);\n});\n" > src/cart/useCart.test.ts
commit "Lena Brandt" "6 days ago 11:00" -m "Fix flaky cart total test"

printf 'export function Gallery({ images }) {\n  return images.map((src) => <img key={src} src={src} loading="lazy" />);\n}\n' > src/Gallery.tsx
commit "Sam Ortiz" "6 days ago 16:00" -m "Lazy-load product gallery images"

printf '# Changelog\n\n## 2.4.0\n\n- Event batching for analytics\n- Lazy-loaded gallery\n- Cart skeleton loaders\n\n## 2.3.2\n\n- Fix cart rounding\n' > CHANGELOG.md
commit "Jonah Reyes" "5 days ago 10:00" -m "Update changelog for 2.4"
fork_checkout=$(git rev-parse HEAD)

sed -i 's/"version": "2.3.2"/"version": "2.4.0"/' package.json
commit "Jonah Reyes" "5 days ago 15:00" -m "Release 2.4.0"
git tag v2.4.0
fork_session=$(git rev-parse HEAD)

sed -i 's/"react": "19.1.0"/"react": "19.2.0"/' package.json
printf '{ "lockfileVersion": 3, "react": "19.2.0" }\n' > package-lock.json
commit "Jonah Reyes" "4 days ago 12:00" -m "Bump React to 19.2 and update lockfile"
fork_search=$(git rev-parse HEAD)

# feature/search-index, part one
git switch -q -c feature/search-index "$fork_search"
printf 'export async function search(query: string) {\n  const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`);\n  return res.json();\n}\n' > src/search/service.ts
printf "import { search } from './service';\n\nexport async function GET(request: Request) {\n  const q = new URL(request.url).searchParams.get('q') ?? '';\n  return Response.json(await search(q));\n}\n" > src/search/route.ts
commit "Dev Patel" "3 days ago 10:00" -m "Scaffold search service and API route"

# feature/checkout-v2, part one
git switch -q -c feature/checkout-v2 "$fork_checkout"
printf "export function ShippingStep() {\n  return null;\n}\n" > src/checkout/ShippingStep.tsx
printf "export function ReviewStep() {\n  return null;\n}\n" > src/checkout/ReviewStep.tsx
commit "Maya Chen" "3 days ago 15:00" -m "Split checkout into step components"

# fix/session-timeout, merged into main
git switch -q -c fix/session-timeout "$fork_session"
printf 'export function scheduleRefresh(expiresAt: number, refresh: () => void) {\n  const lead = 60_000;\n  return setTimeout(refresh, Math.max(0, expiresAt - Date.now() - lead));\n}\n' > src/auth/refresh.ts
commit "Lena Brandt" "yesterday 11:00" -m "Refresh auth token before session expiry"

git switch -q main
stamp=$(date -d "yesterday 16:00" '+%s %z')
GIT_AUTHOR_NAME="Sam Ortiz" GIT_AUTHOR_EMAIL=sam.ortiz@example.com GIT_AUTHOR_DATE=$stamp \
  GIT_COMMITTER_NAME="Sam Ortiz" GIT_COMMITTER_EMAIL=sam.ortiz@example.com GIT_COMMITTER_DATE=$stamp \
  git merge -q --no-ff fix/session-timeout -m "Merge pull request #482 from fix/session-timeout"

# feature/checkout-v2 catches up with main
git switch -q feature/checkout-v2
stamp=$(date -d "5 hours ago" '+%s %z')
GIT_AUTHOR_NAME="Maya Chen" GIT_AUTHOR_EMAIL=maya.chen@example.com GIT_AUTHOR_DATE=$stamp \
  GIT_COMMITTER_NAME="Maya Chen" GIT_COMMITTER_EMAIL=maya.chen@example.com GIT_COMMITTER_DATE=$stamp \
  git merge -q --no-ff main -m "Merge main into feature/checkout-v2"

git push -q origin main fix/session-timeout feature/checkout-v2 --tags
git branch -q --set-upstream-to=origin/main main
git branch -q --set-upstream-to=origin/feature/checkout-v2 feature/checkout-v2

# feature/search-index, part two
git switch -q feature/search-index
printf 'export function trigrams(text: string) {\n  const padded = `  ${text.toLowerCase()} `;\n  const out = new Set<string>();\n  for (let i = 0; i < padded.length - 2; i++) out.add(padded.slice(i, i + 3));\n  return out;\n}\n' > src/search/trigram.ts
commit "Dev Patel" "3 hours ago" -m "Build trigram index for product search"
printf "const cache = new Map<string, unknown>();\n\nexport async function search(query: string) {\n  if (cache.has(query)) return cache.get(query);\n  const res = await fetch(\`/api/search?q=\${encodeURIComponent(query)}\`);\n  const data = await res.json();\n  cache.set(query, data);\n  return data;\n}\n" > src/search/service.ts
printf 'export function debounce<T extends unknown[]>(fn: (...args: T) => void, ms = 200) {\n  let timer: ReturnType<typeof setTimeout>;\n  return (...args: T) => {\n    clearTimeout(timer);\n    timer = setTimeout(() => fn(...args), ms);\n  };\n}\n' > src/search/debounce.ts
commit "Dev Patel" "48 minutes ago" -m "Debounce query input and cache results"
git push -q -u origin feature/search-index

# feature/checkout-v2, two commits ahead of its remote
git switch -q feature/checkout-v2
printf "const patterns = {\n  US: /^\\\\d{5}(-\\\\d{4})?\$/,\n  CA: /^[A-Z]\\\\d[A-Z] ?\\\\d[A-Z]\\\\d\$/,\n  GB: /^[A-Z]{1,2}\\\\d[A-Z\\\\d]? ?\\\\d[A-Z]{2}\$/,\n};\n\nexport function validPostalCode(region: keyof typeof patterns, code: string) {\n  return patterns[region].test(code.trim().toUpperCase());\n}\n" > src/checkout/postalCode.ts
commit "Maya Chen" "2 hours ago" -m "Validate postal codes by region"

cat > src/checkout/PaymentStep.tsx <<'EOF'
import { useCart } from '../cart/useCart';
import { Step } from './Step';
import { CardForm } from './CardForm';
import { ApplePayButton } from './ApplePayButton';
import { useFlag } from '../config/flags';

export function PaymentStep({ onConfirm }) {
  const { total } = useCart();
  const applePay = useFlag('applePay');

  const currency = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  });

  if (total === 0) {
    return (
      <Step title="Payment">
        <p>Your cart is empty.</p>
      </Step>
    );
  }

  return (
    <Step title="Payment">
    {applePay && (
      <ApplePayButton
        amount={total}
        onAuthorize={onConfirm}
      />
    )}
    <CardForm
      compact={applePay}
      onSubmit={onConfirm}
    />
    </Step>
  );
}

export function PaymentSummary({ lines }) {
  return (
    <ul className="summary">
      {lines.map((line) => (
        <li key={line.id}>
          <span>{line.label}</span>
          <span>{line.amount}</span>
        </li>
      ))}
    </ul>
  );
}

export const PAYMENT_STEP_ID = 'payment';
EOF
cat > src/checkout/ApplePayButton.tsx <<'EOF'
import { useEffect, useRef, useState } from 'react';

type Props = {
  amount: number;
  onAuthorize: (token: string) => void;
};

const MERCHANT_ID = 'merchant.com.atlas.web';

function supported() {
  return typeof window !== 'undefined' && 'ApplePaySession' in window;
}

export function ApplePayButton({ amount, onAuthorize }: Props) {
  const [ready, setReady] = useState(false);
  const session = useRef<unknown>(null);

  useEffect(() => {
    if (!supported()) return;
    setReady(true);
  }, []);

  if (!ready) return null;

  function begin() {
    const request = {
      countryCode: 'US',
      currencyCode: 'USD',
      merchantCapabilities: ['supports3DS'],
      supportedNetworks: ['visa', 'masterCard', 'amex'],
      total: { label: 'Atlas', amount: (amount / 100).toFixed(2) },
    };
    session.current = startSession(MERCHANT_ID, request, onAuthorize);
  }

  return (
    <button type="button" className="apple-pay" onClick={begin}>
      Pay with Apple Pay
    </button>
  );
}

function startSession(
  merchant: string,
  request: unknown,
  done: (token: string) => void,
) {
  const ApplePaySession = (window as any).ApplePaySession;
  const s = new ApplePaySession(3, request);
  s.onvalidatemerchant = async (event: any) => {
    const res = await fetch('/api/pay/validate', {
      method: 'POST',
      body: JSON.stringify({ merchant, url: event.validationURL }),
    });
    s.completeMerchantValidation(await res.json());
  };
  s.onpaymentauthorized = (event: any) => {
    done(event.payment.token.paymentData);
    s.completePayment(ApplePaySession.STATUS_SUCCESS);
  };
  s.begin();
  return s;
}
EOF
cat > src/checkout/__tests__/PaymentStep.test.tsx <<'EOF'
import { render, screen } from '@testing-library/react';
import { PaymentStep } from '../PaymentStep';
import * as flags from '../../config/flags';

afterEach(() => {
  jest.restoreAllMocks();
});

test('renders the card form', () => {
  render(<PaymentStep onConfirm={() => {}} />);
  expect(screen.getByRole('form')).toBeInTheDocument();
});

test('hides Apple Pay when the flag is off', () => {
  jest.spyOn(flags, 'useFlag').mockReturnValue(false);
  render(<PaymentStep onConfirm={() => {}} />);
  expect(screen.queryByText('Pay with Apple Pay')).toBeNull();
});

test('shows Apple Pay when the flag is on', () => {
  jest.spyOn(flags, 'useFlag').mockReturnValue(true);
  (window as any).ApplePaySession = function () {};
  render(<PaymentStep onConfirm={() => {}} />);
  expect(screen.getByText('Pay with Apple Pay')).toBeInTheDocument();
});

test('uses the compact card form next to Apple Pay', () => {
  jest.spyOn(flags, 'useFlag').mockReturnValue(true);
  render(<PaymentStep onConfirm={() => {}} />);
  expect(screen.getByRole('form')).toHaveClass('compact');
});

test('shows an empty state', () => {
  render(<PaymentStep onConfirm={() => {}} />);
  expect(screen.queryByText('Your cart is empty.')).toBeNull();
});
EOF
cat > src/config/flags.ts <<'EOF'
const flags = {
  newCart: true,
  searchIndex: false,
  // Apple Pay is rolling out behind this flag; see docs/payments.md.
  applePay: false,
};

export function useFlag(name: keyof typeof flags) {
  return flags[name];
}
EOF
commit "Maya Chen" "12 minutes ago" -F - <<'EOF'
Add Apple Pay to payment step

Shows the Apple Pay button behind the applePay feature flag and routes
it through the existing PaymentIntent flow.
EOF

# A stash from two days ago
printf "export function applyCoupon(total: number, code: string) {\n  if (code === 'FREESHIP') return total;\n  return total;\n}\n" > src/cart/coupon.ts
git add -A
stamp=$(date -d "2 days ago" '+%s %z')
GIT_AUTHOR_DATE=$stamp GIT_COMMITTER_DATE=$stamp git stash push -q -m "Coupon edge cases"

# Uncommitted work: one staged, one modified, one untracked
sed -i 's/applePay: false,/applePay: true,/' src/config/flags.ts
git add src/config/flags.ts
printf '\n## Payments\n\nApple Pay is available in Safari on supported devices.\n' >> README.md
printf '# Payments\n\nNotes on the Apple Pay rollout.\n' > docs/payments.md

echo "demo repository ready: $dest/atlas-web"
