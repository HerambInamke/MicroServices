import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Cloth } from '../Cloth';
import { useApi, useSession } from '../hooks';
import { CodeForm, ListingGrid, type Listing } from '../shop';
import { ROLE_LABEL } from '../ui';

// An example, and labelled so on the page. The weaver's entry has no signature behind it, so only handoffs can be broken.
const EXAMPLE = [
  { role: 'weaver', seed: 'example-loom', what: 'Example: woven and registered in Kanchipuram, 4 March' },
  { role: 'dye-house', seed: 'example-dye', what: 'Received and signed in Arani, 9 March' },
  { role: 'wholesaler', seed: 'example-wholesale', what: 'Received and signed in Chennai, 21 March' },
  { role: 'retailer', seed: 'example-shop', what: 'Received and signed in Pune, 2 April' },
];

export function Home() {
  const session = useSession();
  const [cut, setCut] = useState<number>();
  const [touched, setTouched] = useState(false);
  const { data: sarees } = useApi<Listing[]>('/products?limit=4');

  function toggle(i: number) {
    setTouched(true); // from now on the cloth changes at once instead of weaving itself in again
    setCut(cut === i ? undefined : i);
  }

  return (
    <div className="bleed">
      <section className="shop-hero">
        <div className="shop-label">
          <h1><span>See who wove it,</span> <span>who dyed it</span> <span>and who sold it</span></h1>
          <p>Buy sarees in bulk from wholesalers. Scan the tag on a piece to see everyone who signed for it.</p>
          <div className="actions">
            <Link className="button" to="/catalog">Browse sarees</Link>
            <Link className="button second" to="/verify">Verify a piece</Link>
          </div>
        </div>
        <div className="shop-weave">
          <Cloth bands={EXAMPLE.map((b, i) => ({ role: b.role, seed: b.seed, broken: i === cut }))} cell={6} seconds={touched ? 0.01 : 2.4} />
          <ol aria-label="Example record of one saree">
            {EXAMPLE.map((b, i) => (
              <li key={b.role} className={i === cut ? 'shop-tag bad' : 'shop-tag'}>
                <h2>{ROLE_LABEL[b.role]}</h2>
                <p>{i === cut ? 'Changed. This is not who signed.' : b.what}</p>
                {i > 0 && (
                  <button type="button" className="quiet" onClick={() => toggle(i)}>
                    {i === cut ? 'Undo the change' : 'Change who signed'}<span className="sr-only"> for the {ROLE_LABEL[b.role].toLowerCase()}</span>
                  </button>
                )}
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className={cut === undefined ? 'shop-result' : 'shop-result bad'}>
        <p className="shop-wrap" role="status">
          <b>{cut === undefined ? 'An example record. It matches.' : 'The example record does not match.'}</b>{' '}
          {cut === undefined
            ? 'Each band of cloth is one person who had the saree. Change who signed, and see what happens.'
            : `The ${ROLE_LABEL[EXAMPLE[cut].role].toLowerCase()}'s band has come apart. Anyone who scans the tag sees this, and where it happened.`}
        </p>
      </section>

      <section className="shop-wrap shop-why">
        <h2>Why a changed record shows</h2>
        <div className="stack">
          <p>The weaver registers the saree and puts a tag on it. After that, everyone who receives it signs for it.</p>
          <p>Those signatures go into a public record that nobody can edit, not even us. When you scan a tag, we compare our list with that record. If someone changed a handoff or took one out, the two no longer match.</p>
        </div>
      </section>

      <section className="shop-wrap shop-job">
        <div className="page-head">
          <div>
            <h2>Buy sarees in bulk</h2>
            <p>Many sellers charge less for each piece when you take more. You see the price for your quantity before you order, and you can bargain with the seller by message.</p>
          </div>
          <Link className="button" to="/catalog">Browse sarees</Link>
        </div>
        {!!sarees?.length && <ListingGrid items={sarees} />}
      </section>

      <section className="shop-check-band">
        <div className="shop-wrap">
          <div className="stack">
            <h2>Check the saree in your hands</h2>
            <p>Scan its tag with your phone camera, or type the code here. You do not need an account.</p>
            <CodeForm />
          </div>
          <dl>
            <div><dt>It matches</dt><dd>You see everyone who signed for the piece, and when.</dd></div>
            <div><dt>It does not match</dt><dd>You see which entry was changed, so you can ask the seller about it.</dd></div>
            <div><dt>The code is not registered</dt><dd>The piece may be counterfeit. Do not pay yet.</dd></div>
          </dl>
        </div>
      </section>

      {!session && (
        <section className="shop-wrap shop-join">
          <h2>Do you weave, dye or sell sarees?</h2>
          <p>Create an account to register your pieces, sign for the ones you receive, or list what you sell.</p>
          <p><Link to="/login?new=1">Create an account</Link></p>
        </section>
      )}
    </div>
  );
}
