import {products, selectedProducts} from "./domain.mjs";

export function generateDeviceLicense(record) {
  return {
    name: `${record.code}-DEMO.txt`,
    contents: `授权文件\n用途：流程演示\n申请记录标识：${record.id}\n申请编号：${record.code}\n申请产品：${selectedProducts(record.data).map(key => products[key]).join("、")}\n`
  };
}

export function generateLicense({code, data, authorization, updated}) {
  const contents = {
    format: "license-demo",
    version: 1,
    applicationCode: code,
    licenseNumber: authorization.number,
    project: data.project,
    products: selectedProducts(data),
    validFrom: authorization.start,
    validUntil: authorization.end,
    permanent: authorization.permanent === true,
    issuedAt: updated
  };
  return {
    name: `${code}-DEMO.lic`,
    bytes: new TextEncoder().encode(JSON.stringify(contents, null, 2) + "\n"),
    demo: true
  };
}
