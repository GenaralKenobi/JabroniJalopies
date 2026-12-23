import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Banner, Empty, Field, Page, Row, Section, useFleet, useSafeNavigate } from '../ui/kit';
import { addVehicle, updateSpecs, updateVehicle } from '../data/actions';
import { blobToBytes, processPhoto } from '../data/photos';
import { applySetupSpecs, newVehicle, SETUP_SPECS, setupSpecValues } from '../logic/defaults';
import { parseIntLenient } from '../logic/logic';
import { readingName, type Vehicle } from '../logic/model';
import {
  fillSpecs, lookUpVin, normalizeVin, undoVinFill, vinCheckDigitOk, vinFormFill, vinTitle, vinWellFormed, type VinDetails,
} from '../logic/vin';

export function VehicleFormPage() {
  const { vehicleId } = useParams();
  const fleet = useFleet();
  const navigate = useSafeNavigate();
  const original = vehicleId ? fleet.vehicle(vehicleId) : undefined;
  const [draft, setDraft] = useState<Omit<Vehicle, 'id'>>(() => (original ? structuredClone(original) : newVehicle()));
  const [odometerText, setOdometerText] = useState(String(draft.odometer || ''));
  const [photoUrl, setPhotoUrl] = useState<string>();
  const [error, setError] = useState<string>();
  const [vinDetails, setVinDetails] = useState<VinDetails>();
  const [vinProblem, setVinProblem] = useState<string>();
  const [vinLoading, setVinLoading] = useState(false);
  const vinRequest = useRef<AbortController>(undefined);
  const vinFilled = useRef<ReturnType<typeof vinFormFill>>({});
  const yearPicked = useRef(false);
  const [originalSetup] = useState(() => setupSpecValues(draft.specSections));
  const [setup, setSetup] = useState(originalSetup);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!draft.photo?.length) { setPhotoUrl(undefined); return; }
    const url = URL.createObjectURL(new Blob([draft.photo as BlobPart], { type: 'image/jpeg' }));
    setPhotoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [draft.photo]);

  useEffect(() => () => vinRequest.current?.abort(), []);

  if (vehicleId && !original) return <Page back title="Vehicle"><Empty title="Vehicle not found" /></Page>;
  if (!fleet.isManager) return <Page back title="Vehicle"><Empty title="Managers only">Only managers can add or edit vehicles.</Empty></Page>;

  const unit = draft.readingUnit === 'hr' ? 'hr' : fleet.fleetUnit;
  const set = (change: Partial<Vehicle>) => setDraft((d) => ({ ...d, ...change }));
  const valid = !!(draft.name.trim() || draft.make.trim() || draft.model.trim());

  const vin = normalizeVin(draft.vin);

  function changeVin(text: string) {
    const next = normalizeVin(text);
    if (next === vin) { set({ vin: text }); return; }
    // Take out what the previous VIN filled in, so a corrected VIN starts fresh.
    vinRequest.current?.abort();
    const filled = vinFilled.current;
    vinFilled.current = {};
    setDraft((d) => ({ ...d, vin: text, ...undoVinFill(filled, d, new Date().getFullYear()) }));
    setVinDetails(undefined); setVinProblem(undefined); setVinLoading(false);
    if (vinCheckDigitOk(next)) void lookUp(next);
  }

  async function lookUp(value: string) {
    vinRequest.current?.abort();
    const request = new AbortController();
    vinRequest.current = request;
    setVinProblem(undefined); setVinLoading(true);
    try {
      const details = await lookUpVin(value, request.signal);
      if (request.signal.aborted) return;
      setVinDetails(details);
      setDraft((d) => {
        const fill = vinFormFill(details, d, !original && !yearPicked.current);
        vinFilled.current = fill;
        return { ...d, ...fill };
      });
    } catch (e) {
      if (request.signal.aborted) return;
      setVinProblem((e as Error).message);
    }
    setVinLoading(false);
  }

  /** The truck's specs with what the form and the VIN add. */
  function specsFrom(sections: Vehicle['specSections']) {
    const entered = applySetupSpecs(setup, originalSetup, sections);
    return vinDetails ? fillSpecs(vinDetails, entered) : entered;
  }

  function save() {
    const vehicle = {
      ...draft, name: draft.name.trim(), make: draft.make.trim(), model: draft.model.trim(),
      vin: draft.vin.trim().toUpperCase(), licensePlate: draft.licensePlate.trim().toUpperCase(),
      odometer: parseIntLenient(odometerText) ?? 0,
    };
    try {
      if (original) {
        updateVehicle(fleet, vehicle, original);
        // `original` is the latest copy, in case someone changed the specs while this was open.
        const specs = specsFrom(original.specSections);
        if (JSON.stringify(specs) !== JSON.stringify(original.specSections)) updateSpecs(fleet, original.id, specs);
        navigate(-1);
      } else {
        vehicle.specSections = specsFrom(vehicle.specSections);
        const id = addVehicle(fleet, vehicle);
        navigate(`/v/${id}`, { replace: true });
      }
    } catch (e) { setError((e as Error).message); }
  }

  return (
    <Page title={original ? 'Edit Vehicle' : 'New Vehicle'} inlineTitle back
      actions={<button className="btn plain strong" disabled={!valid} onClick={save}>Save</button>}>
      <h1 className="page-title" style={{ fontSize: 26 }}>{original ? 'Edit Vehicle' : 'New Vehicle'}</h1>
      <Section>
        <div className="row">
          {photoUrl ? <img className="thumb" src={photoUrl} alt="" /> : <span className="thumb" aria-hidden>🚚</span>}
          <span className="grow">
            <input ref={fileInput} className="hidden-file" type="file" accept="image/*" capture="environment"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                try { set({ photo: await blobToBytes(await processPhoto(file, 600, 0.6)) }); } catch (err) { setError((err as Error).message); }
              }} />
            <button className="btn small secondary" onClick={() => fileInput.current?.click()}>📷 {draft.photo ? 'Change Photo' : 'Add Photo'}</button>
            {draft.photo && <button className="btn plain" style={{ color: 'var(--red)' }} onClick={() => set({ photo: undefined })}>Remove</button>}
          </span>
        </div>
      </Section>
      <Section header="VIN" footer={vinDetails
        ? "These are added to the vehicle's specs when you save. Anything already filled in stays as it is."
        : "Fills in the year, make, model, engine and more. The VIN is looked up in the US government's free vehicle database (NHTSA). The iPhone app can scan it with the camera."}>
        <Field label="VIN"><input className="right" value={draft.vin} autoCapitalize="characters" autoCorrect="off" spellCheck={false}
          onChange={(e) => changeVin(e.target.value)} /></Field>
        {vinLoading && <Row><span className="muted">Looking up the VIN…</span></Row>}
        {!vinLoading && !vinDetails && vinWellFormed(vin) && <Row onClick={() => void lookUp(vin)}>Fill In Details from VIN</Row>}
        {vinDetails && <Row><strong>✅ {vinTitle(vinDetails)}</strong></Row>}
        {vinDetails?.specs.map((s) => <Row key={s.label} value={s.value}><span className="caption">{s.label}</span></Row>)}
        {vinWellFormed(vin) && !vinCheckDigitOk(vin) && (
          <Row><span className="caption" style={{ color: 'var(--orange)' }}>This VIN may have a typo: its check digit doesn't match. Compare it with the one on the vehicle.</span></Row>
        )}
        {vinProblem && <Row><span className="caption" style={{ color: 'var(--red)' }}>{vinProblem}</span></Row>}
      </Section>
      <Section footer="A name or unit number makes trucks easy to tell apart (e.g. Truck 12).">
        <Field label="Name"><input value={draft.name} placeholder="Optional" onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Year"><input inputMode="numeric" className="right" value={draft.year || ''} onChange={(e) => { yearPicked.current = true; set({ year: parseIntLenient(e.target.value) ?? 0 }); }} /></Field>
        <Field label="Make"><input value={draft.make} onChange={(e) => set({ make: e.target.value })} /></Field>
        <Field label="Model"><input value={draft.model} onChange={(e) => set({ model: e.target.value })} /></Field>
      </Section>
      <Section>
        <Field label="Reading">
          <select value={draft.readingUnit === 'hr' ? 'hr' : ''} onChange={(e) => set({ readingUnit: e.target.value === 'hr' ? 'hr' : undefined })}>
            <option value="">{fleet.fleetUnit === 'km' ? 'Kilometers' : 'Miles'} (fleet setting)</option>
            <option value="hr">Hours (hour meter)</option>
          </select>
        </Field>
        <Field label={readingName(unit)}><input inputMode="numeric" className="right" value={odometerText} onChange={(e) => setOdometerText(e.target.value)} /><span className="unit">{unit}</span></Field>
        <Field label="License plate"><input className="right" value={draft.licensePlate} onChange={(e) => set({ licensePlate: e.target.value })} /></Field>
      </Section>
      <Section header="Tires and Oil" footer="Tire size and pressures are on the sticker on the driver's door frame, which the iPhone app can read with the camera. Oil type and capacity are in the owner's manual.">
        {SETUP_SPECS.map(({ label, placeholder }) => (
          <Field key={label} label={label}><input className="right" value={setup[label]} placeholder={placeholder} autoCorrect="off" aria-label={label}
            inputMode={placeholder === 'PSI' ? 'numeric' : undefined} onChange={(e) => setSetup((s) => ({ ...s, [label]: e.target.value }))} /></Field>
        ))}
      </Section>
      <Section header="Service Shop or Dealer" footer="Who services this truck. Fill in whatever you have; everyone who can see the truck can call or look it up.">
        <Field label="Name"><input className="right" placeholder="e.g. Main Street Ford" value={draft.serviceContact?.name ?? ''}
          onChange={(e) => set({ serviceContact: { ...draft.serviceContact, name: e.target.value } })} aria-label="Shop name" /></Field>
        <Field label="Phone"><input className="right" type="tel" autoComplete="tel" value={draft.serviceContact?.phone ?? ''}
          onChange={(e) => set({ serviceContact: { ...draft.serviceContact, phone: e.target.value } })} aria-label="Shop phone" /></Field>
        <Field label="Website"><input className="right" type="url" inputMode="url" autoCapitalize="none" autoCorrect="off" value={draft.serviceContact?.website ?? ''}
          onChange={(e) => set({ serviceContact: { ...draft.serviceContact, website: e.target.value } })} aria-label="Shop website" /></Field>
        <Field><textarea rows={2} placeholder="Address" autoComplete="street-address" value={draft.serviceContact?.address ?? ''}
          onChange={(e) => set({ serviceContact: { ...draft.serviceContact, address: e.target.value } })} aria-label="Shop address" /></Field>
      </Section>
      {!valid && <div className="section-footer" style={{ marginTop: -12, marginBottom: 16 }}>Enter a name, make or model.</div>}
      {error && <Banner color="red">{error}</Banner>}
      {!original && <Section><Row><span className="caption">Other fluids, filters and torque can be filled in from the truck's page after saving.</span></Row></Section>}
    </Page>
  );
}
