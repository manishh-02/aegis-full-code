import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SeverityBadge, ScanStatusBadge, FindingStatusBadge } from './Badge';
import type { FindingSeverity, ScanStatus, FindingStatus } from '../../types/domain';

describe('SeverityBadge', () => {
  const severities: FindingSeverity[] = ['critical', 'high', 'medium', 'low', 'info'];

  it.each(severities)('renders the label for severity "%s"', (severity) => {
    render(<SeverityBadge severity={severity} />);
    expect(screen.getByText(severity)).toBeInTheDocument();
  });

  it('applies a distinct style class per severity (critical vs low are visually different)', () => {
    const { container: criticalContainer } = render(<SeverityBadge severity="critical" />);
    const { container: lowContainer } = render(<SeverityBadge severity="low" />);
    const criticalClass = criticalContainer.querySelector('span')?.className ?? '';
    const lowClass = lowContainer.querySelector('span')?.className ?? '';
    expect(criticalClass).toContain('severity-critical');
    expect(lowClass).toContain('severity-low');
    expect(criticalClass).not.toBe(lowClass);
  });
});

describe('ScanStatusBadge', () => {
  const statuses: ScanStatus[] = ['pending', 'running', 'completed', 'failed', 'cancelled'];

  it.each(statuses)('renders the label for scan status "%s"', (status) => {
    render(<ScanStatusBadge status={status} />);
    expect(screen.getByText(status)).toBeInTheDocument();
  });
});

describe('FindingStatusBadge', () => {
  const statuses: FindingStatus[] = [
    'open',
    'ai_investigating',
    'patch_generated',
    'validating',
    'resolved',
    'wont_fix',
    'failed',
  ];

  it.each(statuses)('renders a human-readable label (underscores replaced with spaces) for "%s"', (status) => {
    render(<FindingStatusBadge status={status} />);
    expect(screen.getByText(status.replace('_', ' '))).toBeInTheDocument();
  });
});
