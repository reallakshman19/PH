// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { DonorResourceSender, DonorResourceReceiver } from './donorResourceTransport';

describe('worker donor resource transport', () => {
  it('retains one worker-owned byte identity across insert, replace and append', () => {
    const sender = new DonorResourceSender();
    const receiver = new DonorResourceReceiver();
    const donor = new Uint8Array([1,2,3]);
    const first = sender.encode({kind:'insert',at:0,donor});
    // Structured clone recreates the original input as in a real worker.
    const received = structuredClone(first);
    const one = receiver.decode(received.operation,received.donorResources);
    expect(one.kind).toBe('insert');
    if (one.kind !== 'insert') throw Error('unexpected operation');
    expect(one.donor).not.toBe(donor);
    sender.acknowledge(receiver.retainedIds());
    const second = sender.encode({kind:'replace',at:0,donorPage:1,donor});
    expect(second.donorResources).toHaveLength(0);
    const two = receiver.decode(second.operation,second.donorResources);
    if (two.kind !== 'replace') throw Error('unexpected operation');
    expect(two.donor).toBe(one.donor);
    const third = sender.encode({kind:'append',donors:[donor,donor]});
    const three = receiver.decode(third.operation,third.donorResources);
    if (three.kind !== 'append') throw Error('unexpected operation');
    expect(three.donors[0]).toBe(one.donor);
    expect(three.donors[1]).toBe(one.donor);
  });
  it('does not reject large donors; eviction is acknowledged and the next request resends', () => {
    const sender = new DonorResourceSender();
    const receiver = new DonorResourceReceiver(2,1);
    const large = new Uint8Array([1,2,3]);
    const small = new Uint8Array([4]);
    const first = sender.encode({kind:'append',donors:[large,small,large]});
    expect(first.donorResources).toHaveLength(2);
    const result = receiver.decode(first.operation,first.donorResources);
    if (result.kind !== 'append') throw Error('unexpected operation');
    expect(result.donors).toEqual([large,small,large]);
    sender.acknowledge(receiver.retainedIds());
    const next = sender.encode({kind:'insert',at:0,donor:large});
    expect(next.donorResources).toHaveLength(1);
    expect(receiver.decode(next.operation,next.donorResources)).toMatchObject({kind:'insert',donor:large});
  });
  it('resends resources after worker retirement', () => {
    const sender = new DonorResourceSender();
    const receiver = new DonorResourceReceiver();
    const donor = new Uint8Array([9]);
    const first=sender.encode({kind:'insert',at:0,donor});
    receiver.decode(first.operation,first.donorResources);
    sender.acknowledge(receiver.retainedIds());
    sender.reset(); receiver.reset();
    expect(sender.encode({kind:'insert',at:0,donor}).donorResources).toHaveLength(1);
  });
});
