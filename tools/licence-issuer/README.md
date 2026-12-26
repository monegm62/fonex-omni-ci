# Licence issuer

Makes the key pair and signs the licence file of one Fonex Omni installation. It runs on the owner's own computer,
offline. It is not part of the product: no image contains this folder and no server needs it.
It needs Node 20 or later and nothing else.

## Once: make the key pair

1. Make a folder outside every repository, for example `D:\licence-keys`.
2. `node tools/licence-issuer/licence.mjs keygen --name main-1 --out D:\licence-keys`
3. Type a passphrase twice when it asks. It is not shown. The private key is stored encrypted with it.
4. Copy **only** `main-1.pub` to `chatwoot/engines/omni_core/config/licence_keys/`, commit it and release.
5. Keep `main-1.key` and the passphrase secret, with a second copy in a safe place. Never commit, send or upload the key.
   Whoever has both can make licences. If they are lost, make a new pair under a new name and release its public key.

The name of the key is the name of its file: do not rename either file.

## For each customer: sign a licence

1. The installation owner opens **Workspaces**, finds the **License** card and sends you the **Installation ID**.
2. Sign (one line; it asks for the passphrase):

       node tools/licence-issuer/licence.mjs sign --key D:\licence-keys\main-1.key --installation <Installation ID> --customer "Demo Customer" --plan "Standard" --companies 3 --users 50 --channels 10 --ends 2027-12-31 --out D:\licence-keys\demo-customer.lic

   A limit is a number or `unlimited`. `--ends` is the last valid day. `--grace` is the number of days after it on which
   things can still be added (14 if left out).
3. Check it: `node tools/licence-issuer/licence.mjs show D:\licence-keys\demo-customer.lic --pub D:\licence-keys\main-1.pub`
4. Send the `.lic` file. The owner uploads it on the same card. It works on that installation only.

To renew or change a licence, sign a new one and upload it over the old one. A licence signed before the present one is
refused, so check the date of this computer before you sign.

## What the limits count

All companies of the installation together, suspended ones too: companies, seats (one person in two companies
is two seats; open invitations hold a seat) and channels.
A closed company does not count, nor do its seats and channels. Opening it again needs free places for all of them.

## Replace a key

Make a new pair with a new name and add its public key beside the old one. Sign new licences with the new key. Remove
the old public key only when no customer uses a licence signed with it: such a licence stops being valid, and after
14 days nothing new can be added there.

## Without a passphrase

`keygen ... --no-passphrase` stores the private key unencrypted: whoever copies the file can make licences. Only for a try.

## Test

`node --test tools/licence-issuer/licence.test.mjs`
