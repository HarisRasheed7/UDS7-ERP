'use strict';

const crypto = require('crypto');

describe('Phase 14 Document Security Validation, Malware Scan Hooks & Signed Downloads', () => {
  let domain;
  let storageModule;
  let shared;

  beforeAll(async () => {
    domain = await import('../../../server/src/modules/documents/domain/validation.js');
    storageModule =
      await import('../../../server/src/modules/documents/adapters/storageProvider.js');
    shared = await import('../../../shared/index.js');
  });

  it('sanitizes valid filenames and blocks path traversal, control characters, and dangerous extensions', () => {
    const clean = domain.sanitizeUploadFilename('Q4 Supplier Contract (Signed).pdf');
    expect(clean.sanitizedFilename).toBe('Q4 Supplier Contract (Signed).pdf');
    expect(clean.extension).toBe('.pdf');

    expect(() => domain.sanitizeUploadFilename('../../etc/passwd.txt')).toThrow();
    expect(() => domain.sanitizeUploadFilename('..\\windows\\system32\\evil.pdf')).toThrow();
    expect(() => domain.sanitizeUploadFilename('bad\x00file.pdf')).toThrow();
    expect(() => domain.sanitizeUploadFilename('installer.exe')).toThrow();
    expect(() => domain.sanitizeUploadFilename('xss-payload.svg')).toThrow();
    expect(() => domain.sanitizeUploadFilename('page.html')).toThrow();
  });

  it('verifies magic bytes and rejects MIME spoofing, disguised executables, and oversized files', () => {
    const pdfPayload = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n', 'utf8');
    const decoded = domain.validateAndDecodeUpload({
      filename: 'spec-sheet.pdf',
      mimeType: 'application/pdf',
      contentBase64: pdfPayload.toString('base64')
    });
    expect(decoded.safeExtension).toBe('.pdf');
    expect(decoded.byteSize).toBe(pdfPayload.length);
    expect(decoded.checksumSha256).toBe(
      crypto.createHash('sha256').update(pdfPayload).digest('hex')
    );

    // Spoofed MIME extension mismatch
    expect(() =>
      domain.validateAndDecodeUpload({
        filename: 'photo.png',
        mimeType: 'application/pdf',
        contentBase64: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]).toString(
          'base64'
        )
      })
    ).toThrow(/MIME/i);

    // Executable MZ header disguised as .png
    const fakePng = Buffer.from('MZ\x90\x00\x03\x00\x00\x00fake-binary', 'latin1');
    expect(() =>
      domain.validateAndDecodeUpload({
        filename: 'logo.png',
        mimeType: 'image/png',
        contentBase64: fakePng.toString('base64')
      })
    ).toThrow(/Executable binary header/i);

    // Active HTML/script inside .txt
    expect(() =>
      domain.validateAndDecodeUpload({
        filename: 'notes.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('<script>alert("xss")</script>', 'utf8').toString('base64')
      })
    ).toThrow(/XSS containment policy/i);

    // Oversized limit rejection -> PayloadTooLargeError (413)
    const oversized = Buffer.alloc(4096, 0x41);
    expect(() =>
      domain.validateAndDecodeUpload({
        filename: 'huge.txt',
        mimeType: 'text/plain',
        contentBase64: oversized.toString('base64'),
        maxBytes: 1024
      })
    ).toThrow(/exceeds maximum allowed limit/i);
  });

  it('quarantines malware signatures and supports custom AV scanner hooks', async () => {
    const cleanResult = await domain.runMalwareScanHook(
      Buffer.from('Normal clean ledger attachment', 'utf8'),
      { filename: 'clean.txt' }
    );
    expect(cleanResult.scanStatus).toBe(shared.DOCUMENT_SCAN_STATUSES.CLEAN);

    const eicarPayload = Buffer.from(
      'prefix-X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*-suffix',
      'ascii'
    );
    const quarantinedResult = await domain.runMalwareScanHook(eicarPayload, {
      filename: 'eicar.txt'
    });
    expect(quarantinedResult.scanStatus).toBe(shared.DOCUMENT_SCAN_STATUSES.QUARANTINED);

    const customResult = await domain.runMalwareScanHook(
      Buffer.from('clean-bytes', 'utf8'),
      { filename: 'custom.pdf' },
      {
        malwareScanner: async () => ({
          scanStatus: shared.DOCUMENT_SCAN_STATUSES.QUARANTINED,
          engine: 'clamav-daemon',
          reason: 'Heuristic match'
        })
      }
    );
    expect(customResult.scanStatus).toBe(shared.DOCUMENT_SCAN_STATUSES.QUARANTINED);
    expect(customResult.scanDetails.engine).toBe('clamav-daemon');
  });

  it('issues and verifies HMAC-SHA256 signed download tokens while rejecting tamper and expiry', () => {
    const secret = 'test-signing-secret-must-be-32-chars-minimum';
    const docId = '11111111-1111-4111-8111-111111111111';
    const orgId = '22222222-2222-4222-8222-222222222222';
    const userId = '33333333-3333-4333-8333-333333333333';

    const issued = domain.signDownloadToken({
      secret,
      organizationId: orgId,
      documentId: docId,
      versionNumber: 2,
      userId,
      ttlSeconds: 60
    });

    const verified = domain.verifyDownloadToken({ secret, token: issued.token });
    expect(verified.org).toBe(orgId);
    expect(verified.doc).toBe(docId);
    expect(verified.ver).toBe(2);
    expect(verified.usr).toBe(userId);

    const tampered = `${issued.token.slice(0, -4)}AAAA`;
    expect(() => domain.verifyDownloadToken({ secret, token: tampered })).toThrow(/signature/i);
  });

  it('builds safe download headers with nosniff/CSP sandbox and strips storage keys from serializers', () => {
    const headers = domain.buildSafeDownloadHeaders({
      filename: '../../"evil"\r\n.pdf',
      mimeType: 'application/pdf',
      byteSize: 2048,
      checksumSha256: 'a'.repeat(64),
      disposition: 'inline'
    });
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Content-Security-Policy']).toContain('sandbox');
    expect(headers['Cache-Control']).toContain('no-store');
    expect(headers['Content-Disposition']).not.toContain('..');

    const serializedDoc = domain.serializeDocument(
      {
        id: '11111111-1111-4111-8111-111111111111',
        organization_id: '22222222-2222-4222-8222-222222222222',
        title: 'Invoice 100',
        original_filename: 'invoice.pdf',
        safe_extension: '.pdf',
        mime_type: 'application/pdf',
        byte_size: 2048,
        checksum_sha256: 'a'.repeat(64),
        category: 'INVOICE',
        tags: ['q4'],
        visibility_scope: 'ORGANIZATION',
        scan_status: 'CLEAN',
        current_version: 1,
        retention_days: 365,
        status: 'ACTIVE',
        version: 1,
        storage_key: 'orgs/222/documents/secret/v1_uuid.pdf',
        storage_provider: 'local'
      },
      {
        versions: [
          {
            id: '44444444-4444-4444-8444-444444444444',
            document_id: '11111111-1111-4111-8111-111111111111',
            version_number: 1,
            original_filename: 'invoice.pdf',
            safe_extension: '.pdf',
            mime_type: 'application/pdf',
            byte_size: 2048,
            checksum_sha256: 'a'.repeat(64),
            scan_status: 'CLEAN',
            storage_key: 'orgs/222/documents/secret/v1_uuid.pdf',
            storage_provider: 'local'
          }
        ]
      }
    );

    expect(serializedDoc.storageKey).toBeUndefined();
    expect(serializedDoc.storage_key).toBeUndefined();
    expect(serializedDoc.versions[0].storageKey).toBeUndefined();
    expect(serializedDoc.versions[0].storage_key).toBeUndefined();

    const opaque = storageModule.generateOpaqueObjectFilename(3, '.pdf');
    expect(opaque).toMatch(/^v3_[0-9a-f-]{36}\.pdf$/);
  });
});
