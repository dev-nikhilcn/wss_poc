function ensureArray(value) {
  if (!value) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

function decodeXmlEntities(value) {
  return String(value || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

function tagValue(block, tagName) {
  const re = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)</${tagName}>`, "i");
  const match = String(block || "").match(re);
  return match ? decodeXmlEntities(match[1]) : "";
}

function extractBlocks(xml, tagName) {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)</${tagName}>`, "gi");
  const blocks = [];
  let match;
  while ((match = re.exec(String(xml || ""))) !== null) {
    blocks.push(match[0]);
  }
  return blocks;
}

function normalizeCompany(source) {
  const name =
    source.name ||
    source.NAME ||
    source.COMPANYNAME ||
    source.companyName ||
    "";
  const guid = source.guid || source.GUID || source.COMPANYGUID || "";

  return {
    name: String(name || "").trim(),
    guid: String(guid || "").trim(),
    tallySerialNumber: String(source.tallySerialNumber || source.TALLYSLNO || "").trim(),
    startingFrom: String(source.startingFrom || source.STARTINGFROM || "").trim(),
    booksFrom: String(source.booksFrom || source.BOOKSFROM || "").trim()
  };
}

function parseCompanyListFromTally(tallyResponse) {
  const responseText = typeof tallyResponse === "string"
    ? tallyResponse
    : String(tallyResponse || "");

  if (!responseText.trim()) {
    throw new Error("Tally returned an empty company list response");
  }

  if (/<LINEERROR>/i.test(responseText)) {
    const lineError = tagValue(responseText, "LINEERROR") || "Tally LINEERROR";
    throw new Error(lineError);
  }

  const companies = [];

  for (const block of extractBlocks(responseText, "COMPANY")) {
    companies.push(
      normalizeCompany({
        name: tagValue(block, "NAME") || tagValue(block, "COMPANYNAME"),
        guid: tagValue(block, "GUID"),
        tallySerialNumber: tagValue(block, "TALLYSLNO"),
        startingFrom: tagValue(block, "STARTINGFROM"),
        booksFrom: tagValue(block, "BOOKSFROM")
      })
    );
  }

  if (!companies.length) {
    for (const block of extractBlocks(responseText, "COMPANYNAME")) {
      const name = decodeXmlEntities(
        block.replace(/<\/?COMPANYNAME[^>]*>/gi, "")
      );
      if (name) {
        companies.push(normalizeCompany({ name }));
      }
    }
  }

  // Attribute-style: <COMPANY NAME="...">
  if (!companies.length) {
    const attrRe = /<COMPANY\b[^>]*\bNAME\s*=\s*"([^"]+)"[^>]*>/gi;
    let match;
    while ((match = attrRe.exec(responseText)) !== null) {
      companies.push(normalizeCompany({ name: decodeXmlEntities(match[1]) }));
    }
  }

  return ensureArray(companies).filter((company) => company.name);
}

module.exports = {
  parseCompanyListFromTally
};
