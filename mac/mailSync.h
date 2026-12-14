// Read-only account sync. The selected-message importer is independent.
// JavaScript for Automation uses the same Mail Apple events as AppleScript.
// Only a fixed worker runs. Account identity and offsets travel in a private
// pipe as JSON data. No command, input path or mail text is executable.
#pragma once
#import "mail.h"
#import "calendar.h"

static NSString *const hqMailWorkerSource =
    @"function run() {\n"
     "    'use strict'\n"
     "    try {\n"
     "        ObjC.import('Foundation')\n"
     "        const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile\n"
     "        const request = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)))\n"
     "        const mail = Application('com.apple.mail')\n"
     "        if (!mail.running()) return JSON.stringify({ error: 'mailClosed' })\n"
     "        return JSON.stringify(readSelection(mail, request))\n"
     "    } catch (error) {\n"
     "        const code = Number(error && error.errorNumber)\n"
     "        const cause = [-1743, -1744, -10004].indexOf(code) >= 0 ? 'denied'\n"
     "            : code === -1712 ? 'timeout' : code === -600 ? 'mailClosed'\n"
     "            : error === 'staleCursor' ? error : 'unavailable'\n"
     "        return JSON.stringify({ error: cause })\n"
     "    }\n"
     "}\n"
     "\n"
     "function readSelection(mail, request) {\n"
     "    'use strict'\n"
     "    function clip(value, limit) {\n"
     "        if (value == null) return ''\n"
     "        if (typeof value !== 'string') throw 'unavailable'\n"
     "        return value.slice(0, limit).replace(/[\\uD800-\\uDBFF]$/, '')\n"
     "    }\n"
     "    function identifier(value) {\n"
     "        if (!['string', 'number'].includes(typeof value) || !String(value).length) throw 'unavailable'\n"
     "        return String(value)\n"
     "    }\n"
     "    const accounts = mail.accounts()\n"
     "    if (request.list) {\n"
     "        return { accounts: accounts.map(a => {\n"
     "            const name = clip(a.name(), 180)\n"
     "            const addresses = a.emailAddresses()\n"
     "            const address = clip(addresses && addresses[0], 200)\n"
     "            return { identity: identifier(a.id()), label: clip(name && address && name !== address\n"
     "                ? name + ' (' + address + ')' : name || address || 'Apple Mail', 240) }\n"
     "        }) }\n"
     "    }\n"
     "    // Never resolve an account by display name, list index or current selection.\n"
     "    const matches = accounts.filter(a => identifier(a.id()) === request.account)\n"
     "    if (matches.length !== 1) throw 'unavailable'\n"
     "    const account = matches[0]\n"
     "    const limit = 80\n"
     "    const start = Date.now()\n"
     "    const items = []\n"
     "    const seen = new Set()\n"
     "    function full() { return items.length >= limit || Date.now() - start > 4500 }\n"
     "    function at(message) {\n"
     "        const date = message.dateReceived() || message.dateSent()\n"
     "        return date && Number.isFinite(date.getTime()) ? date.getTime() : 0\n"
     "    }\n"
     "    function append(message, mailbox) {\n"
     "        const identity = identifier(message.id())\n"
     "        if (seen.has(identity)) return\n"
     "        const content = message.content()\n"
     "        const text = clip(content, 20000)\n"
     "        const row = {\n"
     "            identity, title: clip(message.subject(), 240), from: clip(message.sender(), 512),\n"
     "            at: at(message), text: content && content.length > text.length ? text + '…' : text,\n"
     "            unread: message.readStatus() === false, mailbox: clip(mailbox, 512)\n"
     "        }\n"
     "        if (identity !== identifier(message.id())) throw 'staleCursor'\n"
     "        items.push(row)\n"
     "        seen.add(identity)\n"
     "    }\n"
     "\n"
     "    // Opaque continuation contains only offsets and change detectors. These\n"
     "    // fingerprints detect mailbox reorder, not authorization (checked above).\n"
     "    function fingerprint(parts) {\n"
     "        const s = JSON.stringify(parts)\n"
     "        let h = 2166136261\n"
     "        for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)\n"
     "        return h >>> 0\n"
     "    }\n"
     "    function parseCursor(value) {\n"
     "        if (!value) return null\n"
     "        if (value.length > 256 || !/^[a-f0-9]{1,8}(?:[.][a-f0-9]{1,8}){6,}$/.test(value)) throw 'staleCursor'\n"
     "        const [version, offset, total, reverse, marker, head, ...path] = value.split('.').map(x => parseInt(x, 16))\n"
     "        if (version !== 1 || offset > total || reverse > 1 || !path.length) throw 'staleCursor'\n"
     "        return { offset, total, reverse, marker, head, path }\n"
     "    }\n"
     "    const resume = parseCursor(request.cursor)\n"
     "    const stack = []\n"
     "    function enter(parent, index, root) {\n"
     "        const boxes = parent.mailboxes\n"
     "        const count = boxes.length\n"
     "        if (!Number.isSafeInteger(count) || count < 0) throw 'unavailable'\n"
     "        if (!count) return false\n"
     "        if (index >= count) throw 'staleCursor'\n"
     "        let priority = 0\n"
     "        if (root) {\n"
     "            const names = boxes.name()\n"
     "            if (Array.isArray(names)) priority = Math.max(0, names.findIndex(n => /^inbox$/i.test(n)))\n"
     "        }\n"
     "        stack.push({ boxes, index, count, priority })\n"
     "        return true\n"
     "    }\n"
     "    function current() {\n"
     "        const { boxes, index, priority } = stack[stack.length - 1]\n"
     "        return boxes[index === 0 ? priority : index === priority ? 0 : index]\n"
     "    }\n"
     "    function openBox() {\n"
     "        const frame = stack[stack.length - 1]\n"
     "        const box = current()\n"
     "        frame.name = clip(box.name(), 2048)\n"
     "        const messages = box.messages\n"
     "        const count = messages.length\n"
     "        if (!Number.isSafeInteger(count) || count < 0) throw 'unavailable'\n"
     "        const reverse = count > 1 && at(messages[count - 1]) > at(messages[0]) ? 1 : 0\n"
     "        const get = i => messages[reverse ? count - i - 1 : i]\n"
     "        const name = stack.map(f => f.name).join(' / ')\n"
     "        const marker = i => fingerprint([request.account, name, i ? identifier(get(i - 1).id()) : null])\n"
     "        return { box, count, reverse, get, name, marker }\n"
     "    }\n"
     "    function result(next) {\n"
     "        if (identifier(account.id()) !== request.account) throw 'unavailable'\n"
     "        return { items, next }\n"
     "    }\n"
     "    if (!enter(account, 0, true)) {\n"
     "        if (resume) throw 'staleCursor'\n"
     "        return result('')\n"
     "    }\n"
     "    // Keep the newest inbox messages visible even while walking a long archive.\n"
     "    // A newly delivered message can move the previous page's end anchor.\n"
     "    const inbox = openBox()\n"
     "    const head = inbox.count ? inbox.marker(1) : 0\n"
     "    let arrivals = 0\n"
     "    if (resume && head !== resume.head) {\n"
     "        while (arrivals < Math.min(inbox.count, 12) && inbox.marker(arrivals + 1) !== resume.head) {\n"
     "            append(inbox.get(arrivals++), inbox.name)\n"
     "        }\n"
     "    }\n"
     "    if (resume) {\n"
     "        stack[0].index = resume.path[0]\n"
     "        if (stack[0].index >= stack[0].count) throw 'staleCursor'\n"
     "        for (let i = 1; i < resume.path.length; i++) {\n"
     "            const box = current()\n"
     "            stack[i - 1].name = clip(box.name(), 2048)\n"
     "            if (!enter(box, resume.path[i], false)) throw 'staleCursor'\n"
     "        }\n"
     "    }\n"
     "    let restoring = !!resume\n"
     "    while (stack.length) {\n"
     "        const isInbox = stack.length === 1 && stack[0].index === 0\n"
     "        const folder = isInbox ? inbox : openBox()\n"
     "        let offset = 0\n"
     "        if (restoring) {\n"
     "            restoring = false\n"
     "            offset = resume.offset\n"
     "            if (folder.count < resume.total || (resume.total > 1 && resume.reverse !== folder.reverse)) throw 'staleCursor'\n"
     "            if (folder.marker(offset) !== resume.marker) {\n"
     "                const extra = folder.count - resume.total\n"
     "                if (!isInbox || !extra || extra > arrivals || folder.marker(offset + extra) !== resume.marker) throw 'staleCursor'\n"
     "                offset += extra\n"
     "            }\n"
     "        }\n"
     "        while (offset < folder.count && !full()) append(folder.get(offset++), folder.name)\n"
     "        if (folder.box.messages.length !== folder.count) throw 'staleCursor'\n"
     "        if (offset < folder.count || full()) {\n"
     "            const cursor = [1, offset, folder.count, folder.reverse, folder.marker(offset), head]\n"
     "                .concat(stack.map(f => f.index)).map(x => x.toString(16)).join('.')\n"
     "            if (cursor.length > 256 || cursor === request.cursor) throw 'timeout'\n"
     "            return result(cursor)\n"
     "        }\n"
     "        if (enter(folder.box, 0, false)) continue\n"
     "        while (stack.length) {\n"
     "            const frame = stack[stack.length - 1]\n"
     "            if (++frame.index < frame.count) break\n"
     "            stack.pop()\n"
     "        }\n"
     "    }\n"
     "    return result('')\n"
     "}\n";

// Main-thread only. A replacement page must not inherit an in-flight
// discovery or a private account identifier from the old document.
static NSDictionary *hqMailAccountKeys;
static NSUInteger hqMailGeneration;
static __weak NSTask *hqMailActive;

static void hqResetMail(void) {
    hqMailGeneration++;
    hqMailAccountKeys = nil;
    NSTask *worker = hqMailActive;
    if (worker.running) [worker terminate];
    hqMailActive = nil;
}

// Each request uses a short-lived worker off the main thread. It has no shell,
// no user environment, and no stderr sink containing provider diagnostics.
static void hqMailWorker(NSDictionary *request, HQImportReply reply) {
    NSUInteger generation = hqMailGeneration;
    [NSThread detachNewThreadWithBlock:^{
        @autoreleasepool {
            NSData *input = [NSJSONSerialization dataWithJSONObject:request options:0 error:NULL];
            NSPipe *inbox = [NSPipe pipe], *outbox = [NSPipe pipe];
            // Fit in the pipe before launching the reader. This also avoids
            // writing to a broken pipe if script startup or permission fails.
            if (!input.length || input.length > 4096 || !outbox ||
                ![inbox.fileHandleForWriting writeData:input error:NULL] ||
                ![inbox.fileHandleForWriting closeAndReturnError:NULL]) {
                reply(nil, @"unavailable");
                return;
            }
            NSTask *worker = [NSTask new];
            worker.executableURL = [NSURL fileURLWithPath:@"/usr/bin/osascript" isDirectory:NO];
            worker.arguments = @[@"-l", @"JavaScript", @"-e", hqMailWorkerSource];
            worker.environment = @{@"HOME": NSHomeDirectory(), @"TMPDIR": NSTemporaryDirectory(),
                                   @"PATH": @"/usr/bin:/bin"};
            worker.standardInput = inbox.fileHandleForReading;
            worker.standardOutput = outbox;
            worker.standardError = NSFileHandle.fileHandleWithNullDevice;
            if (![worker launchAndReturnError:NULL]) { reply(nil, @"unavailable"); return; }
            [NSOperationQueue.mainQueue addOperationWithBlock:^{
                if (generation != hqMailGeneration) {
                    if (worker.running) [worker terminate];
                    return;
                }
                hqMailActive = worker;
                __weak NSTask *active = worker;
                [NSTimer scheduledTimerWithTimeInterval:35 repeats:NO block:^(NSTimer *timer) {
                    NSTask *pending = active;
                    if (pending.running) [pending terminate];
                }];
            }];
            NSData *data = [outbox.fileHandleForReading readDataToEndOfFileAndReturnError:NULL];
            if (!data) {
                // No reader remains to drain a response larger than the pipe.
                if (worker.running) [worker terminate];
                reply(nil, @"unavailable");
                return;
            }
            [worker waitUntilExit];
            if (worker.terminationStatus != 0) {
                reply(nil, worker.terminationStatus == 15 ? @"timeout" : @"unavailable");
                return;
            }
            if (!data.length || data.length > 12000000) { reply(nil, @"unavailable"); return; }
            NSDictionary *result = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
            if (![result isKindOfClass:NSDictionary.class]) { reply(nil, @"unavailable"); return; }
            NSString *error = result[@"error"];
            if (error) {
                NSArray *known = @[@"denied", @"timeout", @"mailClosed", @"staleCursor"];
                reply(nil, [known containsObject:error] ? error : @"unavailable");
                return;
            }
            reply(result, nil);
        }
    }];
}

// Main-thread only. Keep account identifiers private to the host, and repeat
// discovery after a restart. A missing or ambiguous identifier fails closed.
static void hqMailAccounts(HQImportReply reply) {
    NSUInteger generation = hqMailGeneration;
    hqMailWorker(@{@"list": [NSNumber numberWithBool:YES]}, ^(id result, NSString *error) {
        NSArray *accounts = result[@"accounts"];
        if (error || ![accounts isKindOfClass:NSArray.class]) {
            reply(nil, error ?: @"unavailable");
            return;
        }
        NSMutableArray *labels = [NSMutableArray array];
        NSMutableDictionary *keys = [NSMutableDictionary dictionary];
        for (NSUInteger i = 0; i < accounts.count; ++i) {
            NSDictionary *account = accounts[i];
            if (![account isKindOfClass:NSDictionary.class]) { reply(nil, @"unavailable"); return; }
            NSString *identity = account[@"identity"], *label = account[@"label"];
            NSString *key = [identity isKindOfClass:NSString.class] ? hqDigest(identity) : nil;
            if (!key || keys[key] || ![label isKindOfClass:NSString.class]) {
                reply(nil, @"unavailable");
                return;
            }
            keys[key] = identity;
            [labels addObject:@{@"id": key, @"label": label}];
        }
        [NSOperationQueue.mainQueue addOperationWithBlock:^{
            if (generation != hqMailGeneration) { reply(nil, @"cancelled"); return; }
            hqMailAccountKeys = keys;
            reply(@{@"accounts": labels}, nil);
        }];
    });
}

static void hqMailPage(NSString *accountId, NSString *cursor, HQImportReply reply) {
    if (!accountId.length || accountId.length != 64 || !cursor || cursor.length > 256) {
        reply(nil, @"invalid");
        return;
    }
    if (!hqMailAccountKeys) {
        hqMailAccounts(^(id ignored, NSString *error) {
            if (error) reply(nil, error);
            else hqMailPage(accountId, cursor, reply);
        });
        return;
    }
    NSString *identity = hqMailAccountKeys[accountId];
    if (!identity || ![hqDigest(identity) isEqualToString:accountId]) { reply(nil, @"unavailable"); return; }
    hqMailWorker(@{@"account": identity, @"cursor": cursor}, ^(id result, NSString *error) {
        NSArray *items = result[@"items"];
        NSString *next = result[@"next"];
        if (error || ![items isKindOfClass:NSArray.class] || items.count > 80 ||
            ![next isKindOfClass:NSString.class] || next.length > 256) {
            reply(nil, error ?: @"unavailable");
            return;
        }
        NSMutableArray *rows = [NSMutableArray arrayWithCapacity:items.count];
        for (NSUInteger i = 0; i < items.count; ++i) {
            NSDictionary *item = items[i];
            if (![item isKindOfClass:NSDictionary.class]) { reply(nil, @"unavailable"); return; }
            NSString *message = item[@"identity"];
            if (![message isKindOfClass:NSString.class] || !message.length ||
                ![item[@"title"] isKindOfClass:NSString.class] ||
                ![item[@"from"] isKindOfClass:NSString.class] ||
                ![item[@"text"] isKindOfClass:NSString.class] ||
                ![item[@"at"] isKindOfClass:NSNumber.class] ||
                ![item[@"unread"] isKindOfClass:NSNumber.class] ||
                ![item[@"mailbox"] isKindOfClass:NSString.class]) {
                reply(nil, @"unavailable");
                return;
            }
            NSString *key = hqDigest([NSString stringWithFormat:@"%@:%@", accountId, message]);
            if (!key) { reply(nil, @"unavailable"); return; }
            [rows addObject:@{@"id": key, @"title": item[@"title"], @"from": item[@"from"],
                              @"at": item[@"at"], @"text": item[@"text"],
                              @"unread": item[@"unread"], @"mailbox": item[@"mailbox"]}];
        }
        reply(@{@"items": rows, @"next": next}, nil);
    });
}
