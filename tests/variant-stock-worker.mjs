import Database from "better-sqlite3";
import { parentPort, workerData } from "node:worker_threads";
import { reserveVariantStock } from "../src/lib/product-variants.ts";

const database = new Database(workerData.databasePath);
try {
  const reserve = database.transaction(() => reserveVariantStock(database, {
    productId: workerData.productId,
    variantId: workerData.variantId,
    quantity: 1,
    actorId: "buyer",
    referenceId: workerData.referenceId,
  }));
  reserve.immediate();
  parentPort.postMessage({ result: "reserved" });
} catch (error) {
  parentPort.postMessage({ result: error instanceof Error ? error.message : "unknown" });
} finally {
  database.close();
}
