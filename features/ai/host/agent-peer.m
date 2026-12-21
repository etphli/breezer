// One accepted Unix stream on fd 3. No client-supplied bytes are read.
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#include <bsm/libbsm.h>
#include <libproc.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

static NSString *executable(pid_t pid, audit_token_t *token) {
    char path[PROC_PIDPATHINFO_MAXSIZE];
    int length = token ? proc_pidpath_audittoken(token, path, sizeof path)
                       : proc_pidpath(pid, path, sizeof path);
    return length > 0 ? [NSString stringWithUTF8String:path] : nil;
}

// A signing identifier alone can also be supplied by an ad hoc signature.
// Check the running guest against the Developer ID Application chain first.
static NSDictionary *developerIdentity(audit_token_t token) {
    NSDictionary *attributes = @{
        (__bridge NSString *)kSecGuestAttributeAudit: [NSData dataWithBytes:&token length:sizeof token]
    };
    SecCodeRef guest = NULL;
    SecRequirementRef requirement = NULL;
    CFDictionaryRef info = NULL;
    CFStringRef policy = CFSTR("anchor apple generic and "
        "certificate 1[field.1.2.840.113635.100.6.2.6] exists and "
        "certificate leaf[field.1.2.840.113635.100.6.1.13] exists");
    NSDictionary *identity = nil;
    if (SecCodeCopyGuestWithAttributes(NULL, (__bridge CFDictionaryRef)attributes, 0, &guest) == 0 &&
        SecRequirementCreateWithString(policy, 0, &requirement) == 0 &&
        SecCodeCheckValidity(guest, kSecCSStrictValidate, requirement) == 0 &&
        SecCodeCopySigningInformation(guest, kSecCSSigningInformation, &info) == 0) {
        NSDictionary *fields = (__bridge NSDictionary *)info;
        NSString *identifier = fields[(__bridge NSString *)kSecCodeInfoIdentifier];
        NSString *team = fields[(__bridge NSString *)kSecCodeInfoTeamIdentifier];
        if (identifier.length && team.length)
            identity = @{@"signingId": identifier, @"teamId": team};
    }
    if (info) CFRelease(info);
    if (requirement) CFRelease(requirement);
    if (guest) CFRelease(guest);
    return identity;
}

int main(void) {
    @autoreleasepool {
        pid_t pid;
        audit_token_t token;
        socklen_t size = sizeof pid;
        if (getsockopt(3, SOL_LOCAL, LOCAL_PEERPID, &pid, &size) || size != sizeof pid || pid <= 1)
            return 1;
        size = sizeof token;
        if (getsockopt(3, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) || size != sizeof token ||
            audit_token_to_pid(token) != pid || audit_token_to_euid(token) != geteuid())
            return 2;
        NSString *path = executable(pid, &token);
        if (!path) return 3;
        NSDictionary *identity = developerIdentity(token);
        if (![path isEqualToString:executable(pid, &token)]) return 3;

        // Parent PIDs can be reused. Stop at inaccessible processes and never
        // use these records for the signer's identity or the permission key.
        NSMutableArray *chain = [NSMutableArray arrayWithObject:@{@"pid": @(pid), @"path": path}];
        pid_t current = pid;
        while (chain.count < 20) {
            struct proc_bsdinfo info;
            if (proc_pidinfo(current, PROC_PIDTBSDINFO, 0, &info, sizeof info) != sizeof info ||
                info.pbi_ppid <= 1 || info.pbi_uid != geteuid()) break;
            current = info.pbi_ppid;
            NSString *parent = executable(current, NULL);
            if (!parent) break;
            [chain addObject:@{@"pid": @(current), @"path": parent}];
        }
        NSDictionary *report = @{@"pid": @(pid), @"auditPid": @(audit_token_to_pid(token)),
                                 @"ancestry": chain, @"developer": identity ?: NSNull.null};
        NSData *json = [NSJSONSerialization dataWithJSONObject:report options:0 error:NULL];
        return json.length && fwrite(json.bytes, 1, json.length, stdout) == json.length ? 0 : 4;
    }
}
