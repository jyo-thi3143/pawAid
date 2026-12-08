require("dotenv").config({
  path: require("path").join(__dirname, "../.env"),
  quiet: true
});

const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const Vet = require("./models/Vet");

const CANDIDATES_PATH = path.join(__dirname, "data", "vetCandidates.json");
const DRY_RUN = process.argv.includes("--dry-run");

const STREET_SUFFIXES = {
  avenue: "ave",
  boulevard: "blvd",
  circle: "cir",
  court: "ct",
  drive: "dr",
  highway: "hwy",
  lane: "ln",
  parkway: "pkwy",
  place: "pl",
  road: "rd",
  street: "st",
  terrace: "ter",
  turnpike: "tpke"
};

function normalizeText(value, normalizeStreet = false) {
  if (value == null) return "";

  const words = String(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (!normalizeStreet) return words.join(" ");
  return words.map(word => STREET_SUFFIXES[word] || word).join(" ");
}

function normalizePhone(value) {
  return String(value || "").replace(/\D/g, "");
}

function normalizedLocation(record) {
  return {
    name: normalizeText(record.name),
    address: normalizeText(record.address, true),
    city: normalizeText(record.city),
    state: normalizeText(record.state),
    zip: String(record.zip || "").replace(/\D/g, "").slice(0, 5),
    phone: normalizePhone(record.phone)
  };
}

function exactKey(record) {
  const item = normalizedLocation(record);
  const locality = [item.city, item.state, item.zip].join("|");

  // Resources without a fixed street address are matched by name and
  // service-area location; no fabricated address is introduced.
  if (!item.address) {
    return [item.name, locality, record.locationType || ""].join("|");
  }

  return [item.name, item.address, item.city, item.state, item.zip].join("|");
}

function levenshtein(left, right) {
  if (left === right) return 0;
  if (!left.length) return right.length;
  if (!right.length) return left.length;

  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + cost
      );
    }
    previous = current;
  }
  return previous[right.length];
}

function similarity(left, right) {
  if (!left || !right) return 0;
  return 1 - levenshtein(left, right) / Math.max(left.length, right.length);
}

function sameRegion(a, b) {
  return a.state === b.state && Boolean(a.state) &&
    (!a.city || !b.city || a.city === b.city);
}

function findPossibleDuplicate(candidate, existingRecords) {
  const candidateNorm = normalizedLocation(candidate);

  for (const existing of existingRecords) {
    const existingNorm = normalizedLocation(existing);
    const sameName = candidateNorm.name === existingNorm.name;
    const nameSimilarity = similarity(candidateNorm.name, existingNorm.name);
    const sameAddress = Boolean(candidateNorm.address && existingNorm.address) &&
      candidateNorm.address === existingNorm.address;
    const samePostal = Boolean(candidateNorm.zip && existingNorm.zip) &&
      candidateNorm.zip === existingNorm.zip;
    const samePhone = Boolean(candidateNorm.phone && existingNorm.phone) &&
      candidateNorm.phone === existingNorm.phone;

    if (sameName && sameRegion(candidateNorm, existingNorm) &&
        (sameAddress || samePostal || (!candidateNorm.address && !existingNorm.address))) {
      return existing;
    }

    if (sameRegion(candidateNorm, existingNorm) && sameAddress) {
      return existing;
    }

    // Similar names are only a duplicate signal for service-area records
    // without street addresses. Separate clinic locations can share a brand
    // and city while still being distinct resources.
    const serviceAreaNameMatch = !candidateNorm.address && !existingNorm.address &&
      nameSimilarity >= 0.82;
    const sharedPhoneNameMatch = samePhone && nameSimilarity >= 0.55;
    if (sameRegion(candidateNorm, existingNorm) &&
        (serviceAreaNameMatch || sharedPhoneNameMatch)) {
      return existing;
    }
  }

  return null;
}

function loadCandidates() {
  const parsed = JSON.parse(fs.readFileSync(CANDIDATES_PATH, "utf8"));
  if (!Array.isArray(parsed)) {
    throw new Error("Candidate data must be a JSON array");
  }
  return parsed;
}

function makeReport() {
  return {
    added: [],
    skipped: [],
    needsReview: [],
    failedValidation: []
  };
}

function printReport(report, dryRun) {
  console.log(dryRun ? "DRY RUN — no records were written." : "Import finished.");

  for (const [label, key] of [
    ["Added", "added"],
    ["Already exists / skipped", "skipped"],
    ["Possible duplicate / needs review", "needsReview"],
    ["Failed validation", "failedValidation"]
  ]) {
    console.log(`\n${label}: ${report[key].length}`);
    for (const entry of report[key]) {
      const detail = entry.reason ? ` — ${entry.reason}` : "";
      const matched = entry.matchedName ? ` (matches: ${entry.matchedName})` : "";
      console.log(`- ${entry.name}${matched}${detail}`);
    }
  }
}

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error("MONGO_URI is not configured");

  // Disable connection-time index/collection creation. The dry-run code path
  // below only performs reads and document validation; it has no write calls.
  mongoose.set("autoIndex", false);
  const candidates = loadCandidates();
  const report = makeReport();

  await mongoose.connect(uri, {
    autoIndex: false,
    autoCreate: false,
    serverSelectionTimeoutMS: 10000
  });

  try {
    const existingRecords = await Vet.find({})
      .select("name organizationId resourceType locationType address city state zip phone isDeleted")
      .lean();

    for (const candidate of candidates) {
      const record = {
        ...candidate,
        isApproved: false,
        isDeleted: false,
        isFree: false
      };
      const document = new Vet(record);

      try {
        await document.validate();
      } catch (error) {
        report.failedValidation.push({
          name: candidate.name || "(unnamed record)",
          reason: error.message
        });
        continue;
      }

      const key = exactKey(record);
      const exactMatch = existingRecords.find(existing => exactKey(existing) === key);
      if (exactMatch) {
        report.skipped.push({
          name: candidate.name,
          matchedName: exactMatch.name,
          reason: "normalized name/address/locality already exists"
        });
        continue;
      }

      const possibleMatch = findPossibleDuplicate(record, existingRecords);
      if (possibleMatch) {
        report.needsReview.push({
          name: candidate.name,
          matchedName: possibleMatch.name,
          reason: "similar name, address, locality, or phone; no changes made"
        });
        continue;
      }

      if (DRY_RUN) {
        report.added.push({ name: candidate.name });
        existingRecords.push({ ...record, _id: `dry-run-${report.added.length}` });
        continue;
      }

      try {
        const inserted = await Vet.create(record);
        report.added.push({ name: candidate.name });
        existingRecords.push(inserted.toObject());
      } catch (error) {
        report.failedValidation.push({
          name: candidate.name,
          reason: error.message
        });
      }
    }

    printReport(report, DRY_RUN);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(async error => {
  const connectionFailure = error.name === "MongooseServerSelectionError" ||
    /ECONN|querySrv|server selection|timed out/i.test(error.message || "");
  console.error(connectionFailure
    ? "Importer stopped: could not reach MongoDB for the read-only scan; no records were changed."
    : `Importer stopped: ${error.message}`);
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  process.exitCode = 1;
});
