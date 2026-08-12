import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Footer } from './Footer';

describe('Footer', () => {
  it('renders the required "Made by Manish" attribution', () => {
    render(<Footer />);
    expect(screen.getByText('Made by Manish')).toBeInTheDocument();
  });

  it('renders as a semantic <footer> element with the expected id', () => {
    render(<Footer />);
    const footer = screen.getByText('Made by Manish').closest('footer');
    expect(footer).not.toBeNull();
    expect(footer?.id).toBe('app-footer');
  });
});
