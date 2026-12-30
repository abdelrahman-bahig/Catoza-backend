import "dotenv/config";
import { UploadService } from "../services/upload.service.js";

async function main() {
  console.log("=== Testing Cloudflare R2 Local Upload ===");
  const config = UploadService.getR2Config();
  console.log("R2 Config:", {
    endpoint: config.endpoint,
    bucket: config.bucket,
    accountId: config.accountId,
    hasAccessKey: Boolean(config.accessKeyId),
    hasSecretKey: Boolean(config.secretAccessKey),
    publicUrl: config.publicUrl || "(not set - using proxy/relative url)",
  });

  const client = UploadService.getS3Client();
  if (!client) {
    throw new Error("S3Client could not be initialized! Please check R2 credentials in .env");
  }
  console.log("✓ S3 Client successfully initialized for Cloudflare R2");

  // Sample valid PNG (receipt)
  const sampleReceiptBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJAD/6gh35RAAAAAElFTkSuQmCC";

  console.log("\n1. Testing UploadService.saveImage (Receipt)...");
  const receiptResult = await UploadService.saveImage({
    base64Data: sampleReceiptBase64,
    type: "receipts",
    filename: "grocery_supermarket_receipt.png",
    contentType: "image/png",
  });
  console.log("✓ Receipt uploaded successfully:", receiptResult);

  // Sample valid JPEG (avatar)
  const sampleAvatarBase64 =
    "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAAKAAoBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

  console.log("\n2. Testing UploadService.saveImage (Avatar)...");
  const avatarResult = await UploadService.saveImage({
    base64Data: sampleAvatarBase64,
    type: "avatars",
    filename: "user_profile_picture.jpg",
    contentType: "image/jpeg",
  });
  console.log("✓ Avatar uploaded successfully:", avatarResult);

  console.log("\n3. Testing Pre-signed PUT URL generation & direct HTTP upload...");
  const meta = await UploadService.getUploadMetadata({
    type: "receipts",
    filename: "direct_presigned_receipt.png",
    contentType: "image/png",
    sizeBytes: Buffer.from(sampleReceiptBase64, "base64").length,
  });
  console.log("Pre-signed upload metadata generated:", {
    fileKey: meta.fileKey,
    uploadUrlPrefix: meta.uploadUrl.substring(0, 80) + "...",
  });

  const uploadRes = await fetch(meta.uploadUrl, {
    method: "PUT",
    headers: {
      "Content-Type": "image/png",
    },
    body: Buffer.from(sampleReceiptBase64, "base64"),
  });

  if (!uploadRes.ok) {
    const errorText = await uploadRes.text();
    throw new Error(`Direct pre-signed upload failed (${uploadRes.status}): ${errorText}`);
  }
  console.log("✓ Direct pre-signed upload via HTTP PUT succeeded with status 200 OK!");

  console.log("\n4. Testing UploadService.getFile (Reading back uploaded files from Cloudflare R2)...");
  const readReceipt = await UploadService.getFile(receiptResult.fileKey);
  if (!readReceipt) {
    throw new Error("Could not read back receipt file from R2!");
  }
  console.log("✓ Successfully retrieved receipt from R2:", {
    fileKey: receiptResult.fileKey,
    contentType: readReceipt.contentType,
    contentLength: readReceipt.contentLength,
  });

  const readAvatar = await UploadService.getFile(avatarResult.fileKey);
  if (!readAvatar) {
    throw new Error("Could not read back avatar file from R2!");
  }
  console.log("✓ Successfully retrieved avatar from R2:", {
    fileKey: avatarResult.fileKey,
    contentType: readAvatar.contentType,
    contentLength: readAvatar.contentLength,
  });

  const readPresigned = await UploadService.getFile(meta.fileKey);
  if (!readPresigned) {
    throw new Error("Could not read back pre-signed uploaded file from R2!");
  }
  console.log("✓ Successfully retrieved pre-signed upload from R2:", {
    fileKey: meta.fileKey,
    contentType: readPresigned.contentType,
    contentLength: readPresigned.contentLength,
  });

  console.log("\n🎉 ALL CLOUDFLARE R2 LOCAL UPLOAD AND VERIFICATION TESTS PASSED!");
}

main().catch((err) => {
  console.error("Test failed with error:", err);
  process.exit(1);
});
